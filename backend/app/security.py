"""In-process abuse protection: request rate limiting and sign-in lockout.

Both keep their counters in memory, so each server process limits on its own.
That is enough for a single instance; several instances behind a load balancer
would each allow the full budget (move the counters to Redis to share them).
"""

from __future__ import annotations

import ipaddress
import logging
import threading
import time
from collections import defaultdict, deque

from app.config import settings

logger = logging.getLogger(__name__)


class SlidingWindowLimiter:
    """Allow at most `limit` events per `window` seconds for each key."""

    def __init__(self, limit: int, window_seconds: float) -> None:
        self.limit = limit
        self.window = window_seconds
        self._events: dict[str, deque[float]] = defaultdict(deque)
        self._lock = threading.Lock()

    def _trim(self, events: deque[float], now: float) -> None:
        while events and now - events[0] > self.window:
            events.popleft()

    def hit(self, key: str) -> tuple[bool, int]:
        """Record an event. Returns (allowed, seconds until a slot frees up)."""
        now = time.monotonic()
        with self._lock:
            events = self._events[key]
            self._trim(events, now)
            if len(events) >= self.limit:
                retry = int(self.window - (now - events[0])) + 1
                return False, max(retry, 1)
            events.append(now)
            if len(self._events) > 50_000:  # keep memory bounded under scanning traffic
                for stale in [k for k, v in self._events.items() if not v][:10_000]:
                    self._events.pop(stale, None)
            return True, 0


class LoginThrottle:
    """Slow down password and code guessing without letting anyone lock out a user.

    Three counters, all over the same window:

    * username + IP: the hard lock. Five misses from one address lock that address
      out of that account, and nobody else.
    * IP: an address guessing across many accounts (credential stuffing) is
      locked out of all of them after 4x the limit.
    * username, from any address: a guess spread over many addresses still hits
      a ceiling (10x the limit). It does not apply to addresses this account has
      signed in from successfully, so an attacker cannot lock the owner out from
      their usual network.
    """

    KNOWN_IPS_PER_USER = 10
    KNOWN_IP_TTL = 30 * 24 * 3600

    def __init__(self, max_failures: int, lockout_minutes: int, ip_factor: int = 4, account_factor: int = 10) -> None:
        self.max_failures = max_failures
        self.window = lockout_minutes * 60
        self.ip_limit = max_failures * ip_factor
        self.account_limit = max_failures * account_factor
        self._failures: dict[str, deque[float]] = defaultdict(deque)
        self._known: dict[str, dict[str, float]] = {}
        self._lock = threading.Lock()

    @staticmethod
    def _user(username: str) -> str:
        return username.strip().lower()

    def _keys(self, username: str, ip: str) -> tuple[str, str, str]:
        user = self._user(username)
        return f"pair:{user}|{ip}", f"ip:{ip}", f"account:{user}"

    def _is_known(self, username: str, ip: str, now: float) -> bool:
        seen = self._known.get(self._user(username), {}).get(ip)
        return seen is not None and now - seen < self.KNOWN_IP_TTL

    def retry_after(self, username: str, ip: str) -> int:
        """Seconds the caller must wait, or 0 when a sign-in may be attempted."""
        now = time.monotonic()
        pair_key, ip_key, account_key = self._keys(username, ip)
        limits = [(pair_key, self.max_failures), (ip_key, self.ip_limit)]
        with self._lock:
            if not self._is_known(username, ip, now):
                limits.append((account_key, self.account_limit))
            waits = []
            for key, limit in limits:
                events = self._failures[key]
                while events and now - events[0] > self.window:
                    events.popleft()
                if len(events) >= limit:
                    waits.append(int(self.window - (now - events[0])) + 1)
            return max(waits, default=0)

    def record_failure(self, username: str, ip: str) -> None:
        now = time.monotonic()
        with self._lock:
            for key in self._keys(username, ip):
                self._failures[key].append(now)
            if len(self._failures) > 50_000:  # bounded under scanning traffic
                for stale in [k for k, v in self._failures.items() if not v][:10_000]:
                    self._failures.pop(stale, None)

    def record_success(self, username: str, ip: str) -> None:
        """Clear this address's misses on this account and remember the address.

        The IP counter is not cleared: otherwise signing in to one's own account
        would reset a credential-stuffing budget.
        """
        now = time.monotonic()
        pair_key, _, _ = self._keys(username, ip)
        with self._lock:
            self._failures.pop(pair_key, None)
            known = self._known.setdefault(self._user(username), {})
            known[ip] = now
            if len(known) > self.KNOWN_IPS_PER_USER:
                del known[min(known, key=known.get)]


request_limiter = SlidingWindowLimiter(settings.rate_limit_per_minute, 60)
login_throttle = LoginThrottle(settings.login_max_failures, settings.login_lockout_minutes)


def _networks(entries: list[str]) -> list[ipaddress.IPv4Network | ipaddress.IPv6Network]:
    networks = []
    for entry in entries:
        try:
            networks.append(ipaddress.ip_network(entry, strict=False))
        except ValueError:
            logger.warning("Ignoring invalid TRUSTED_PROXIES entry: %r", entry)
    return networks


_trusted_networks = _networks(settings.trusted_proxy_list)


def _is_trusted(address: str, networks) -> bool:
    try:
        ip = ipaddress.ip_address(address)
    except ValueError:
        return False
    return any(ip in network for network in networks)


def client_ip(headers, client, trusted=None) -> str:
    """The address to rate-limit and lock out on.

    X-Forwarded-For is written by whoever sends the request, so it is believed
    only when the connection comes from a configured proxy. Then the list is read
    from the right (each proxy appends the address it received the request
    from) and the first address that is not itself a trusted proxy is the client.
    """
    networks = _trusted_networks if trusted is None else trusted
    peer = client.host if client else "unknown"
    forwarded = headers.get("x-forwarded-for")
    if not forwarded or not networks or not _is_trusted(peer, networks):
        return peer
    hops = [hop.strip() for hop in forwarded.split(",") if hop.strip()]
    for hop in reversed(hops):
        if not _is_trusted(hop, networks):
            return hop
    return hops[0] if hops else peer

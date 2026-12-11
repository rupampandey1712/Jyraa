FROM python:3.11-slim

WORKDIR /app

RUN apt-get update && apt-get install -y \
    curl \
    gcc \
    g++ \
    gnupg \
    unixodbc-dev \
    && curl -fsSL https://packages.microsoft.com/keys/microsoft.asc | gpg --dearmor -o /usr/share/keyrings/microsoft-prod.gpg \
    && curl -fsSL https://packages.microsoft.com/config/debian/12/prod.list > /etc/apt/sources.list.d/mssql-release.list \
    && apt-get update \
    && ACCEPT_EULA=Y apt-get install -y msodbcsql18 \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY . .

EXPOSE 8000

# Several worker processes so one slow request cannot stall the rest. Each
# worker keeps its own rate-limit counters; background tasks are claimed
# atomically, so running the worker thread in every process is safe.
ENV WEB_CONCURRENCY=2
# --no-proxy-headers: uvicorn must not rewrite the client address from
# X-Forwarded-For (with --forwarded-allow-ips='*' anyone could pick their own
# address and dodge rate limits and lockout). The app decides which proxies to
# believe from TRUSTED_PROXIES.
CMD ["sh", "-c", "uvicorn app.main:app --host 0.0.0.0 --port 8000 --workers ${WEB_CONCURRENCY} --no-proxy-headers"]

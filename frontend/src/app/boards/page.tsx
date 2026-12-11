import { Redirect } from '@/components/work/Redirect';

/** Boards, sprints and queries now live inside each project. */
export default function LegacyRoute() {
  return <Redirect to="/" />;
}

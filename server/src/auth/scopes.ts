// Finisher is a shared queue. A grant for a user's private QCoder sessions
// must never implicitly grant access to the queue or shared builder controls.
export const finisherScopes = {
  read: "qcoder.finisher.read",
  start: "qcoder.finisher.start",
  write: "qcoder.finisher.write",
  stop: "qcoder.finisher.stop",
} as const;

export const sessionScopes = [
  "qcoder.sessions.read",
  "qcoder.sessions.start",
  "qcoder.sessions.write",
  "qcoder.sessions.stop",
] as const;

export const qcoderScopes = [...sessionScopes, ...Object.values(finisherScopes)] as const;

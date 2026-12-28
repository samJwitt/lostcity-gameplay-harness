export interface LoginProblem {
  /** What the owner reads. */
  text: string;
  /** When to try again; null means only the owner can fix it. */
  retryMs: number | null;
  /** The name or password was refused. */
  refused?: true;
}

const known: [RegExp, LoginProblem][] = [
  [
    /invalid username or password/i,
    {
      text: 'The server refused this name and password. If the name is new, someone else may already use it.',
      retryMs: null,
      refused: true,
    },
  ],
  [
    /account has been disabled/i,
    { text: 'This account is disabled on the server.', retryMs: null },
  ],
  [
    /has been updated/i,
    {
      text: "The server runs a different version of the game. The harness's pinned version must be updated. Or, if it is the same version, the server has a login key of its own: enter it with the address under Settings.",
      retryMs: null,
    },
  ],
  [
    /already logged in/i,
    { text: 'The account is still logged in. Trying again.', retryMs: 60_000 },
  ],
  [
    /login limit exceeded|login attempts exceeded/i,
    { text: 'Too many logins. Waiting before the next try.', retryMs: 60_000 },
  ],
  [/world is full/i, { text: 'The world is full. Trying again.', retryMs: 60_000 }],
  [/being updated/i, { text: 'The server is restarting. Trying again.', retryMs: 30_000 }],
  [
    /members account|members-only/i,
    { text: 'The server says this account needs members access.', retryMs: null },
  ],
];

/** Read the client's login screen message. Unknown ones count as a passing connection problem. */
export function loginProblem(message: string): LoginProblem {
  const match = known.find(([pattern]) => pattern.test(message));
  return (
    match?.[1] ?? { text: `Could not log in: ${message || 'no reason given'}`, retryMs: 15_000 }
  );
}

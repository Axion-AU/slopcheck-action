// Fixture: TypeScript escapes the scanner counts.
// @ts-ignore
const user = (input as any).user;
const rows = (input as any).rows;

export function render(input: unknown) {
  return { user, rows };
}

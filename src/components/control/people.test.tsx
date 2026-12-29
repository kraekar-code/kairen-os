import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { FirstSteps } from "./first-steps";
import { DeleteAccountForm, PersonRow } from "./people";
import { AccountMenu } from "./topbar";

const act = async () => ({});
const AT = "2027-01-02T10:00:00.000Z";

test("a person's row says where they are and what the button does", () => {
  const row = (member: object) => renderToStaticMarkup(<PersonRow member={{ ownerId: "github_1", login: "ada", invitedAt: AT, ...member }} remove={act} />).replaceAll(/<[^>]+>/g, " ");
  assert.match(row({}), /Invited Jan 2, 2027, not signed in yet .*Withdraw/);
  assert.match(row({ joinedAt: AT }), /Joined Jan 2, 2027 .*Remove/);
  assert.match(row({ joinedAt: AT, leavingAt: AT }), /data is still being deleted.*Finish deleting/);
});

test("deleting an account names what stays on GitHub, how to come back, and what to type", () => {
  const guest = renderToStaticMarkup(<DeleteAccountForm login="ada" host={false} action={act} />);
  assert.match(guest, /What is on GitHub stays yours/);
  assert.match(guest, /you will need a new invitation/);
  assert.match(guest, /Type ada to confirm/);
  assert.match(renderToStaticMarkup(<DeleteAccountForm login="host" host action={act} />), /sign in again, to an empty account/);
});

test("the first steps offer one button, the next step's", () => {
  const buttons = (aiKey: boolean) => [...renderToStaticMarkup(<FirstSteps aiKey={aiKey} />).matchAll(/<a [^>]*>([^<]+)<\/a>/g)].map((match) => match[1]);
  assert.deepEqual([buttons(false), buttons(true)], [["Add a key"], ["Create a project"]]);
});

test("the account menu names People for the hosts only, and neither page with shared accounts", () => {
  const links = (props: object) => [...renderToStaticMarkup(<AccountMenu initial="A" handle="ada" signOutAction={async () => {}} {...props} />).matchAll(/href="(\/settings\/(?:people|account))"/g)].map((match) => match[1]);
  assert.deepEqual([links({}), links({ account: true }), links({ account: true, people: true })], [[], ["/settings/account"], ["/settings/people", "/settings/account"]]);
});

test("every way to the invitations and to the deletion checks who asks on the server", () => {
  const read = (file: string) => readFileSync(file, "utf8");
  assert.match(read("src/app/(app)/settings/people/page.tsx"), /if \(!isHost\(user\.login\)\) notFound\(\);/);
  const actions = read("src/app/(app)/actions-impl/people.ts");
  const exported = [...actions.matchAll(/export async function \w+\([^)]*\): Promise<ActionState> \{\n([\s\S]*?)\n\}/g)].map((match) => match[1]);
  assert.equal(exported.length, 2);
  for (const body of exported) assert.match(body, /^ {2}(?:if \(!\(await host\(\)\)\)|const user = await host\(\);\n {2}if \(!user\)) return NOT_A_HOST;/);
});

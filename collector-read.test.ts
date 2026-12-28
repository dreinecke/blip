import { expect, test } from "bun:test";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const canonical = "+15551234567";
const alias = "fixture@c.us";
const start = "2020-01-02 12:00:00";
const seen = "2020-01-02 12:01:00";
const newer = "2020-01-02 12:02:00";

function fixture(keywords = "off") {
  const home = mkdtempSync(join(tmpdir(), "blip-read-"));
  const bin = join(home, "bin");
  const config = join(home, ".config", "blip");
  const state = join(home, ".local", "state", "blip");
  for (const dir of [bin, config, state]) mkdirSync(dir, {recursive: true});
  for (const name of ["imsg", "bun"]) {
    copyFileSync(join(import.meta.dir, "scripts/harness/fixture-bridge"), join(bin, name));
    chmodSync(join(bin, name), 0o700);
  }
  writeFileSync(join(config, "bridge.conf"), "push_read=off\nspam_keywords=" + keywords + "\n");
  const path = join(state, "state.json");
  writeFileSync(path, JSON.stringify({readMark: start, watermark: start, personAliases: {[alias]: canonical}}));
  function rows(chat: string, stamps: string[] | null) {
    if (!stamps) return "offline";
    return JSON.stringify(stamps.map(ts => ({chat, handle: chat, from_me: false, ts, text: ""})));
  }
  return (mac: string[] | null, whatsapp: string[] | null, through?: string) => {
    const args = through ? ["--read", canonical, "--seen", through] : [];
    const result = Bun.spawnSync([process.execPath, join(import.meta.dir, "collector.ts"), ...args], {
      cwd: home,
      env: {HOME: home, PATH: bin, XDG_RUNTIME_DIR: home,
        FIXTURE_IMESSAGE: rows(canonical, mac), FIXTURE_WHATSAPP: rows(alias, whatsapp),
        FIXTURE_SCANS: join(home, "scans")},
    });
    expect(result.exitCode).toBe(0);
    const response = JSON.parse(result.stdout.toString());
    expect(response.ok).toBe(true);
    expect(response.persisted).toBe(true);
    const scans = join(home, "scans");
    return {response, saved: JSON.parse(readFileSync(path, "utf8")),
      scans: existsSync(scans) ? readFileSync(scans, "utf8").trim().split("\n") : []};
  };
}

test("a poll clears only rendered rows across both members of a conversation", () => {
  const poll = fixture();
  const {response, saved} = poll([seen, newer], [seen, newer], seen);
  expect(response.readPush).toBe("off");
  expect(response.unread).toBe(1);
  expect(response.threads.map((thread: {unread: number}) => thread.unread)).toEqual([2]);
  expect(saved.unreadCounts).toEqual({[canonical]: 2});
  expect(saved.unreadOldest).toEqual({[canonical]: newer});
  expect(poll([seen, newer], [seen, newer], newer).response.unread).toBe(0);
});

test("an older surface cannot rewind read marks on either member", () => {
  const poll = fixture();
  poll([newer], [newer], newer);
  const {saved} = poll([newer], [newer], seen);
  expect(saved.readMarks).toEqual({[canonical]: newer, [alias]: newer});
  expect(poll([newer], [newer]).response.unread).toBe(0);
});

test("a read during an outage cannot clear unseen rows from the silent bridge", () => {
  const poll = fixture();
  expect(poll([newer], []).response.unread).toBe(1);
  const {response, saved} = poll(null, [seen], seen);
  expect(response.unread).toBe(1);
  expect(saved.unreadOldest).toEqual({[canonical]: newer});
  expect(saved.readMarks[canonical]).toBeUndefined();
  expect(response.threads[0].unread).toBe(1);
});

test("a missing alias keeps its own unread count without counting the active member twice", () => {
  const poll = fixture();
  poll([seen], [newer]);
  const silent = poll([seen], null, seen);
  expect(silent.response.unread).toBe(1);
  expect(silent.response.threads[0].unread).toBe(1);
  expect(silent.saved.unreadCounts).toEqual({[canonical]: 1});
  expect(silent.saved.readMarks[alias]).toBeUndefined();
  expect(poll(null, [newer]).saved.unreadCounts).toEqual({[canonical]: 1});
  expect(poll([seen], [newer], newer).response.unread).toBe(0);
});

test("a keyword scan that one chat keeps failing does not run again on the next poll", () => {
  const poll = fixture("sample");
  expect(poll([seen], [seen]).scans).toEqual(["imessage", "whatsapp"]);
  const {saved, scans} = poll([seen], [newer]);
  expect(scans).toEqual(["imessage", "whatsapp"]);
  expect(saved.keywordScans.imessage).toHaveLength(1);
  expect(saved.scannedKeywords).toEqual([]);
  expect(Object.keys(saved.keywordMuted)).toEqual(["found@c.us"]);
});

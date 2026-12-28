import { describe, expect, spyOn, test } from "bun:test";
import {
  Waha, attachmentsOf, bodyText, chatId, chatName, chatOf, contactJid, explain,
  fromStamp, handleFromJid, isSkippableChat, isWhatsAppChat, isWhatsAppGroup,
  loadConfig, onOff, parseConf, parseKeyFile, readFlag, recent, senderHandle,
  senderName, toChatInfo, toMessage, toStamp,
} from "./waha";
import type { WaChatSummary, WaMessage } from "./waha";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// A direct message of Dave's own, shaped as WAHA 2026.8.1/GOWS returns it.
const OUTBOUND: WaMessage = {
  id: "true_100000000000001@lid_3A000000000000000001",
  timestamp: 1789200100,
  from: "100000000000001@lid",
  fromMe: true,
  body: "😊",
  hasMedia: false,
  ack: 3,
  ackName: "READ",
  _data: { Info: { Chat: "100000000000001@lid", PushName: "Pat", IsFromMe: true } },
};

// An inbound photo in a group: `from` is the ROOM, the person is in _data.
const GROUP_PHOTO: WaMessage = {
  id: "false_27840000000-1400000001@g.us_AC00_10000000000002@lid",
  timestamp: 1789190000,
  from: "27840000000-1400000001@g.us",
  participant: "10000000000002@lid",
  fromMe: false,
  body: null,
  hasMedia: true,
  ack: 3,
  ackName: "READ",
  _data: {
    Info: {
      Chat: "27840000000-1400000001@g.us", SenderAlt: "447700900213@s.whatsapp.net",
      PushName: "Colin Ashby", IsGroup: true, Type: "media", MediaType: "image",
    },
    Message: { imageMessage: { mimetype: "image/jpeg", fileLength: 120000, caption: null } },
  },
};

const UNREAD: WaMessage = { ...GROUP_PHOTO, ack: 2, ackName: "DEVICE" };
const UNKNOWN_ACK: WaMessage = { ...GROUP_PHOTO, ack: null, ackName: "UNKNOWN" };

describe("config", () => {
  test("bridge.conf is parsed as data, comments and quotes stripped", () => {
    const conf = parseConf([
      "# a comment",
      "host=you@your-mac",
      "remote_bin='$HOME/.blip/bin'   # trailing note",
      'waha_url="http://127.0.0.1:3010"',
      "malformed",
      "=nokey",
    ].join("\n"));
    expect(conf["host"]).toBe("you@your-mac");
    expect(conf["remote_bin"]).toBe("$HOME/.blip/bin");
    expect(conf["waha_url"]).toBe("http://127.0.0.1:3010");
    expect(conf["malformed"]).toBeUndefined();
    expect(conf[""]).toBeUndefined();
  });

  test("the API key comes out of WAHA's own env file", () => {
    expect(parseKeyFile("WAHA_PRINT_QR=false\nWHATSAPP_API_KEY=abc123\n")).toBe("abc123");
    expect(parseKeyFile("nothing here")).toBe("");
  });

  test("on/off keys", () => {
    expect(onOff("on")).toBe(true);
    expect(onOff("YES")).toBe(true);
    expect(onOff("off")).toBe(false);
    expect(onOff(undefined)).toBe(false);
    expect(onOff("nonsense", true)).toBe(true);
  });

  test("sending is off unless bridge.conf asks for it by name", () => {
    const read = (p: string) => p.endsWith("bridge.conf")
      ? "waha_session=main\nwaha_key=k\n" : "";
    expect(loadConfig(read).send).toBe(false);
    const on = (p: string) => p.endsWith("bridge.conf")
      ? "waha_session=main\nwaha_key=k\nwaha_send=on\n" : "";
    expect(loadConfig(on).send).toBe(true);
  });

  test("a missing bridge.conf leaves working defaults", () => {
    const conf = loadConfig(() => { throw new Error("ENOENT"); });
    expect(conf.url).toBe("http://127.0.0.1:3010");
    expect(conf.key).toBe("");
    expect(conf.send).toBe(false);
  });

  test("a trailing slash on waha_url never doubles up", () => {
    const conf = loadConfig((p) => p.endsWith("bridge.conf") ? "waha_url=http://h:3010///" : "");
    expect(conf.url).toBe("http://h:3010");
  });
});

describe("ids", () => {
  test("a JID's suffix says what it is", () => {
    expect(isWhatsAppChat("27820000000@c.us")).toBe(true);
    expect(isWhatsAppChat("27840000000-1400000001@g.us")).toBe(true);
    expect(isWhatsAppChat("100000000000001@lid")).toBe(true);
    expect(isWhatsAppGroup("27840000000-1400000001@g.us")).toBe(true);
    expect(isWhatsAppGroup("27820000000@c.us")).toBe(false);
    expect(isSkippableChat("status@broadcast")).toBe(true);
  });

  test("no iMessage identity can be mistaken for a WhatsApp one", () => {
    for (const id of ["+353840000000", "pat@example.com", "chat123456", "a".repeat(32), ""]) {
      expect(isWhatsAppChat(id)).toBe(false);
    }
  });

  test("whatsmeow's @s.whatsapp.net and WAHA's @c.us are the same person", () => {
    expect(contactJid("447700900213@s.whatsapp.net")).toBe("447700900213@c.us");
    expect(contactJid("447700900213@c.us")).toBe("447700900213@c.us");
    expect(contactJid("100000000000001@lid")).toBe("100000000000001@lid");
  });

  test("a JID renders as a number only where a name is missing", () => {
    expect(handleFromJid("353840000000@c.us")).toBe("+353840000000");
    expect(handleFromJid("100000000000001@lid")).toBe("100000000000001@lid");
  });
});

describe("timestamps", () => {
  test("unix seconds become the sortable local stamp Blip compares", () => {
    const stamp = toStamp(1789200100);
    expect(stamp).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    expect(fromStamp(stamp)).toBe(1789200100);
  });

  test("a missing timestamp is an empty stamp, never 1970", () => {
    expect(toStamp(0)).toBe("");
    expect(toStamp(NaN)).toBe("");
    expect(fromStamp("")).toBe(0);
    expect(fromStamp("not a date")).toBe(0);
  });

  test("stamps sort lexically in timestamp order", () => {
    const a = toStamp(1789200100);
    const b = toStamp(1789200101);
    expect(a < b).toBe(true);
  });
});

describe("message mapping", () => {
  test("a group message is attributed to the person, never to the room", () => {
    const m = toMessage(GROUP_PHOTO, "27840000000-1400000001@g.us", "Ashby Cousins");
    expect(m.name).toBe("Colin Ashby");
    expect(m.handle).toBe("447700900213@c.us");
    expect(m.chat).toBe("27840000000-1400000001@g.us");
  });

  test("the LID in `from` never reaches a field a person reads", () => {
    expect(senderHandle(GROUP_PHOTO)).toBe("447700900213@c.us");
    expect(senderName(GROUP_PHOTO)).toBe("Colin Ashby");
  });

  test("a DM takes its name from the conversation, a group does not", () => {
    expect(senderName({ ...GROUP_PHOTO, _data: { Info: {} } }, "Casey Lane", "27820000000@c.us"))
      .toBe("Casey Lane");
    expect(senderName({ ...GROUP_PHOTO, _data: { Info: {} } }, "Ashby Cousins", "27840000000-1400000001@g.us"))
      .toBe(null);
  });

  test("Dave's own message is addressed to the conversation, not to himself", () => {
    const m = toMessage(OUTBOUND, "27820000000@c.us", "Casey Lane");
    expect(m.from_me).toBe(true);
    expect(m.handle).toBe("27820000000@c.us");
    expect(m.name).toBe(null);
  });

  test("the conversation list's id wins over _data.Info.Chat", () => {
    // Info.Chat is the @lid addressing form of the same conversation; taking
    // it would split one thread in two.
    expect(chatOf(OUTBOUND, "27820000000@c.us")).toBe("27820000000@c.us");
    expect(toMessage(OUTBOUND, "27820000000@c.us").chat).toBe("27820000000@c.us");
  });

  test("read state is only claimed where WhatsApp actually says", () => {
    expect(readFlag(GROUP_PHOTO)).toBe(true);      // ack 3 — read on some device
    expect(readFlag(UNREAD)).toBe(false);          // ack 2 — delivered, not read
    expect(readFlag(UNKNOWN_ACK)).toBeUndefined(); // no receipt: local marks decide
    expect(readFlag(OUTBOUND)).toBe(true);         // our own is never unread
  });

  test("an absent receipt leaves `read` off the record entirely", () => {
    expect("read" in toMessage(UNKNOWN_ACK, "x@g.us")).toBe(false);
    expect(toMessage(UNREAD, "x@g.us").read).toBe(false);
  });

  test("media is metadata only, and the caption is the text", () => {
    const att = attachmentsOf(GROUP_PHOTO)!;
    expect(att[0]!.mime).toBe("image/jpeg");
    expect(att[0]!.bytes).toBe(120000);
    expect(att[0]!.name).toBe("Photo");
    expect(attachmentsOf(OUTBOUND)).toBe(null);
    expect(bodyText(GROUP_PHOTO)).toBe("");
    const captioned = {
      ...GROUP_PHOTO,
      _data: { ...GROUP_PHOTO._data, Message: { imageMessage: { caption: "on the beach" } } },
    };
    expect(bodyText(captioned)).toBe("on the beach");
  });

  test('a literal "null" body is not a message that says null', () => {
    expect(bodyText({ ...OUTBOUND, body: "null" })).toBe("");
    expect(bodyText({ ...OUTBOUND, body: "hello" })).toBe("hello");
  });
});

describe("chat mapping", () => {
  const ROW: WaChatSummary = {
    id: "27820000000@c.us",
    name: "Casey Lane",
    lastMessage: OUTBOUND,
    _chat: { id: "27820000000@c.us", name: "Casey Lane", conversationTimestamp: 1789200100 },
  };

  test("a conversation becomes the ChatInfo the collector merges", () => {
    const info = toChatInfo(ROW)!;
    expect(info.id).toBe("27820000000@c.us");
    expect(info.name).toBe("Casey Lane");
    expect(info.service).toBe("WhatsApp");
    expect(info.last_from_me).toBe(true);
    expect(info.pinned).toBe(false);
    expect(info.pin_order).toBe(null);
  });

  test("an unnamed conversation falls back to the number, not the JID", () => {
    const info = toChatInfo({ ...ROW, name: null, _chat: null })!;
    expect(info.name).toBe("+27820000000");
  });

  test("the story feed is not a conversation", () => {
    expect(toChatInfo({ ...ROW, id: "status@broadcast", _chat: null })).toBe(null);
    expect(toChatInfo({ ...ROW, id: "", _chat: null })).toBe(null);
  });

  test("id has shipped as a string and as an object; both are read", () => {
    expect(chatId({ id: "1@c.us" })).toBe("1@c.us");
    expect(chatId({ id: { user: "1", server: "c.us" } as any })).toBe("1@c.us");
    expect(chatId({ id: { _serialized: "1@c.us" } as any })).toBe("1@c.us");
    expect(chatId({ id: null as any, _chat: { id: "2@c.us" } })).toBe("2@c.us");
    expect(chatId({})).toBe("");
    expect(chatName({ name: "  " })).toBe(null);
  });

  test("a photo in the preview becomes a named attachment, so it reads as Photo", () => {
    const info = toChatInfo({ ...ROW, lastMessage: GROUP_PHOTO })!;
    expect(info.last_attachment).toEqual({ name: "Photo", mime: "image/jpeg" });
  });
});

// --------------------------------------------------------------- transport

/** A fetch stub: route → body. Records what was asked for. */
function stubFetch(routes: Record<string, unknown>, calls: string[] = []) {
  return async (url: string, init?: any) => {
    calls.push(`${init?.method || "GET"} ${url.replace(/^https?:\/\/[^/]+/, "")}`);
    const path = url.replace(/^https?:\/\/[^/]+/, "");
    const key = Object.keys(routes).find((r) => path.startsWith(r));
    if (key === undefined) {
      return { ok: false, status: 404, json: async () => ({ message: "not found" }) };
    }
    return { ok: true, status: 200, json: async () => routes[key] };
  };
}

const CONF = { url: "http://127.0.0.1:3010", session: "main", key: "k", send: false };

describe("transport", () => {
  test("every call carries the API key, and never in the URL", async () => {
    const calls: string[] = [];
    const waha = new Waha(CONF, stubFetch({ "/api/sessions/main": { status: "WORKING" } }, calls));
    expect(await waha.status()).toBe("WORKING");
    expect(calls[0]).toBe("GET /api/sessions/main");
    expect(calls[0]).not.toContain("key");
  });

  test("a rejected key says which file to fix", async () => {
    const waha = new Waha(CONF, async () => ({
      ok: false, status: 401, json: async () => ({ message: "Unauthorized" }),
    }));
    try { await waha.status(); expect(true).toBe(false); }
    catch (e) { expect(explain(e)).toContain("waha_key_file"); }
  });

  test("a failure names the fix rather than the stack", () => {
    expect(explain(new Error("fetch failed"))).toContain("container is down");
    expect(explain(new Error("SCAN_QR_CODE"))).toContain("link it by QR");
  });

  test("marking read reaches WhatsApp's unscoped sendSeen", async () => {
    const calls: string[] = [];
    const waha = new Waha(CONF, stubFetch({ "/api/sendSeen": { ok: true } }, calls));
    await waha.sendSeen("1@c.us");
    // The session-scoped path does not exist on this API and 404s every time.
    expect(calls).toEqual(["POST /api/sendSeen"]);
  });

  test("a conversation's rows can be bounded by the read mark", async () => {
    const calls: string[] = [];
    const waha = new Waha(CONF, stubFetch({ "/api/main/chats/": [] }, calls));
    await waha.messages("1@c.us", 50, { sinceStamp: toStamp(1789000000), inboundOnly: true });
    expect(calls[0]).toContain("filter.timestamp.gte=1789000000");
    expect(calls[0]).toContain("filter.fromMe=false");
    expect(calls[0]).toContain("downloadMedia=false");
  });

  test("group members come back as handles with the names WhatsApp has", async () => {
    const waha = new Waha(CONF, stubFetch({
      "/api/main/groups/": [
        { JID: "1@lid", PhoneNumber: "447700900213@s.whatsapp.net", DisplayName: "Colin" },
        { JID: "2@lid", PhoneNumber: "", DisplayName: "" },
      ],
    }));
    expect(await waha.participants("g@g.us")).toEqual([
      { handle: "447700900213@c.us", name: "Colin" },
      { handle: "2@lid", name: "" },
    ]);
  });
});

describe("recent", () => {
  const rows: WaChatSummary[] = [
    { id: "a@c.us", name: "A", lastMessage: { ...OUTBOUND, timestamp: 1789200100 } },
    { id: "b@c.us", name: "B", lastMessage: { ...UNREAD, from: "b@c.us", participant: null, timestamp: 1789200050, _data: { Info: { SenderAlt: "b@s.whatsapp.net" } } } },
    { id: "status@broadcast", name: null, lastMessage: { ...OUTBOUND, timestamp: 1789200200 } },
  ];

  test("the story feed never enters the model", async () => {
    const waha = new Waha(CONF, stubFetch({ "/api/main/chats/overview": rows, "/api/main/chats/": [] }));
    const out = await recent(waha, 150, "");
    expect(out.map((m) => m.chat)).not.toContain("status@broadcast");
  });

  test("only a conversation that MOVED and is inbound costs a second call", async () => {
    const calls: string[] = [];
    const waha = new Waha(CONF, stubFetch(
      { "/api/main/chats/overview": rows, "/api/main/chats/": [] }, calls));
    // A mark newer than everything: nothing moved, so one call and no more.
    await recent(waha, 150, toStamp(1789300000));
    expect(calls.filter((c) => c.includes("/messages"))).toHaveLength(0);

    calls.length = 0;
    await recent(waha, 150, toStamp(1789000000));
    // "a" is Dave's own and is never chased; only the inbound "b" is.
    const chased = calls.filter((c) => c.includes("/messages"));
    expect(chased).toHaveLength(1);
    expect(chased[0]).toContain("b%40c.us");
  });

  test("rows come back oldest-first and de-duplicated", async () => {
    const dup = { ...UNREAD, from: "b@c.us", participant: null, timestamp: 1789200050, _data: { Info: { SenderAlt: "b@s.whatsapp.net" } } };
    const waha = new Waha(CONF, stubFetch({
      "/api/main/chats/overview": rows,
      "/api/main/chats/": [dup],
    }));
    const out = await recent(waha, 150, toStamp(1789000000));
    expect(out.filter((m) => m.id === dup.id)).toHaveLength(1);
    for (let i = 1; i < out.length; i++) expect(out[i - 1]!.ts <= out[i]!.ts).toBe(true);
  });

  test("one conversation failing does not lose the poll", async () => {
    const waha = new Waha(CONF, async (url: string) => {
      if (url.includes("/messages")) throw new Error("boom");
      if (url.includes("overview")) return { ok: true, status: 200, json: async () => rows };
      return { ok: false, status: 500, json: async () => ({}) };
    });
    const out = await recent(waha, 150, toStamp(1789000000));
    expect(out.length).toBeGreaterThan(0);
  });
});

describe("one-message lookup and media bytes", () => {
  test("message() asks for exactly one id, encoded", async () => {
    const calls: string[] = [];
    const waha = new Waha(CONF, stubFetch({
      "/api/main/chats/27830000000-1400000002%40g.us/messages/": GROUP_PHOTO,
    }, calls));
    const hit = await waha.message("27830000000-1400000002@g.us", GROUP_PHOTO.id!);
    expect(hit?.id).toBe(GROUP_PHOTO.id);
    expect(calls[0]).toBe(
      "GET /api/main/chats/27830000000-1400000002%40g.us/messages/"
      + encodeURIComponent(GROUP_PHOTO.id!),
    );
  });

  const bytesFetch = (body: Uint8Array, calls: string[] = [], ok = true, status = 200) =>
    async (url: string, init?: any) => {
      calls.push(`${url} ${init?.headers?.["X-Api-Key"] ?? "-"} ${init?.signal ? "signalled" : "no-signal"}`);
      return { ok, status, arrayBuffer: async () => body };
    };

  test("mediaBytes rewrites the origin to the configured one and keeps the path", async () => {
    const calls: string[] = [];
    const waha = new Waha(CONF, bytesFetch(new Uint8Array([1, 2, 3]), calls));
    // WAHA handed back port 3000 while listening on 3010 — the origin is
    // dropped, only path and query survive.
    const buf = await waha.mediaBytes("http://localhost:3000/api/files/main/ABCD.jpeg?x=1", 1024);
    expect(buf?.length).toBe(3);
    expect(calls[0]).toContain("http://127.0.0.1:3010/api/files/main/ABCD.jpeg?x=1");
    expect(calls[0]).toContain(" k signalled");
  });

  test("an external CDN url passes through untouched — profile pictures live there", async () => {
    const calls: string[] = [];
    const waha = new Waha(CONF, bytesFetch(new Uint8Array([9]), calls));
    const buf = await waha.mediaBytes("https://pps.whatsapp.net/v/t61.24694-24/x.jpg?oe=1", 1024);
    expect(buf?.length).toBe(1);
    expect(calls[0]).toContain("https://pps.whatsapp.net/v/t61.24694-24/x.jpg?oe=1");
  });

  test("a non-OK body is a miss, never HTML piped out as an attachment", async () => {
    const waha = new Waha(CONF, bytesFetch(new TextEncoder().encode("<html>404</html>"), [], false, 404));
    expect(await waha.mediaBytes("http://x:1/api/files/main/a.jpg", 1024)).toBe(null);
  });

  test("the byte cap and the empty body are enforced", async () => {
    const big = new Uint8Array(10);
    const capped = new Waha(CONF, bytesFetch(big));
    expect(await capped.mediaBytes("http://x:1/a", 5)).toBe(null);
    const empty = new Waha(CONF, bytesFetch(new Uint8Array(0)));
    expect(await empty.mediaBytes("http://x:1/a", 5)).toBe(null);
  });

  test("a fetch that dies is a miss, not a crash", async () => {
    const waha = new Waha(CONF, async () => { throw new Error("fetch failed"); });
    expect(await waha.mediaBytes("http://x:1/a", 5)).toBe(null);
  });
});

describe("attachment resampling", () => {
  const { resample } = require("./wa") as typeof import("./wa");

  test("--jpeg pipes through magick with auto-orient and the dimension cap", () => {
    const seen: any[] = [];
    const fake = (opts: any) => {
      seen.push(opts);
      return { stdout: Buffer.from("resampled") };
    };
    const out = resample(Buffer.from("original"), 1600, fake);
    expect(out.toString()).toBe("resampled");
    expect(seen[0].cmd).toEqual(["magick", "-", "-auto-orient", "-resize", "1600x1600>", "jpg:-"]);
    expect(Buffer.from(seen[0].stdin).toString()).toBe("original");
  });

  test("a failing binary falls back to the original bytes", () => {
    expect(resample(Buffer.from("original"), 1600, () => ({ stdout: Buffer.alloc(0) })).toString())
      .toBe("original");
    expect(resample(Buffer.from("original"), 1600, () => { throw new Error("no magick"); }).toString())
      .toBe("original");
  });
});

describe("keyword history", () => {
  const room = (count: number) => Array.from({length: count}, (_, index) => ({id: "room" + index + "@c.us"}));

  test("finds older messages and later chats beyond both page limits", async () => {
    const { keywordHistory } = await import("./waha");
    const chats = Array.from({length: 501}, (_, index) => ({id: "room" + index + "@c.us"}));
    const messages = Array.from({length: 201}, (_, index) => ({ id: String(index), body: index === 200 ? "Sample" : "other" }));
    const result = await keywordHistory({
      status: async () => "WORKING",
      overview: async (limit, offset = 0) => chats.slice(offset, offset + limit),
      messages: async (chat, limit, {offset = 0} = {}) => chat === chats[500]!.id
        ? messages.slice(offset, offset + limit) : [],
    }, ["sample"]);
    expect(result).toEqual({ complete: true, matches: [{chat: chats[500]!.id, index: 0}] });
  });

  test("one failed chat or a stopped session makes the scan incomplete", async () => {
    const { keywordHistory } = await import("./waha");
    const bridge = {
      status: async () => "WORKING",
      overview: async (_limit: number, offset = 0) => offset ? [] : [{id: "a@c.us"}, {id: "b@c.us"}],
      messages: async (chat: string) => {
        if (chat === "b@c.us") throw Error("offline");
        return [{id: "one", body: "sample"}];
      },
    };
    expect(await keywordHistory(bridge, ["sample"])).toEqual({complete: false, matches: [{chat: "a@c.us", index: 0}]});
    expect((await keywordHistory({...bridge, status: async () => "STOPPED"}, ["sample"])).complete).toBe(false);
  });

  test.each([
    ["one chat", "room3%40c.us/messages", room(12).filter(chat => chat.id !== "room3@c.us")],
    ["the list of chats", "/overview", []],
    ["the session", "/api/sessions/", []],
  ])("a request that is never answered holds up nothing else: %s", async (_what, unanswered, searched) => {
    const { keywordHistory } = await import("./waha");
    const waha = new Waha(CONF, (url, init) => {
      if (url.includes(unanswered)) return new Promise((_, reject) => {
        init.signal?.addEventListener("abort", () => reject(init.signal.reason));
      });
      const { pathname, searchParams } = new URL(url);
      const body = pathname.startsWith("/api/sessions/") ? { status: "WORKING" }
        : Number(searchParams.get("offset")) ? []
        : pathname.endsWith("/overview") ? room(12) : [{ id: "one", body: "sample" }];
      return Promise.resolve({ ok: true, json: async () => body });
    });
    const limit = spyOn(AbortSignal, "timeout").mockImplementation(() => {
      const controller = new AbortController();
      setImmediate(() => controller.abort(new Error("no answer in time")));
      return controller.signal;
    });
    try {
      const result = await Promise.race([keywordHistory(waha, ["sample"]), Bun.sleep(2000).then(() => "still waiting")]);
      expect(result).toEqual({ complete: false, matches: searched.map(chat => ({ chat: chat.id, index: 0 })) });
    } finally {
      limit.mockRestore();
    }
  });

  test("a chat that fails halfway keeps what its earlier pages held", async () => {
    const { keywordHistory } = await import("./waha");
    const page = Array.from({length: 200}, (_, index) => ({id: String(index), body: index ? "other" : "sample"}));
    const reported: unknown[] = [];
    const result = await keywordHistory({
      status: async () => "WORKING",
      overview: async (_limit, offset = 0) => offset ? [] : [{id: "a@c.us"}],
      messages: async (_chat, _limit, {offset = 0} = {}) => {
        if (offset) throw Error("offline");
        return page;
      },
    }, ["sample", "absent"], found => reported.push(...found));
    expect(result).toEqual({complete: false, matches: [{chat: "a@c.us", index: 0}]});
    expect(reported).toEqual(result.matches);
  });

  test("the scan prints a match while another chat still keeps it waiting", async () => {
    const release = Promise.withResolvers<void>();
    const gateway = Bun.serve({hostname: "127.0.0.1", port: 0, async fetch(request) {
      const {pathname, searchParams} = new URL(request.url);
      if (pathname.startsWith("/api/sessions/")) return Response.json({status: "WORKING"});
      if (Number(searchParams.get("offset"))) return Response.json([]);
      if (pathname.endsWith("/overview")) return Response.json([{id: "stuck@c.us"}, {id: "a@c.us"}]);
      if (pathname.includes("stuck")) await release.promise;
      return Response.json([{id: "one", body: "sample"}]);
    }});
    const home = mkdtempSync(join(tmpdir(), "blip-scan-"));
    mkdirSync(join(home, ".config", "blip"), {recursive: true});
    writeFileSync(join(home, ".config", "blip", "bridge.conf"), `waha_url=http://127.0.0.1:${gateway.port}\nwaha_key=fixture\n`);
    const scan = Bun.spawn([process.execPath, join(import.meta.dir, "wa.ts"), "--json", "search", "--stdin", "--history"], {
      stdin: new Blob(['["sample"]']), stdout: "pipe", env: {HOME: home, PATH: ""},
    });
    try {
      const reader = scan.stdout.getReader();
      const first = new TextDecoder().decode((await reader.read()).value);
      expect(JSON.parse(first)).toEqual({matches: [{chat: "a@c.us", index: 0}]});
      release.resolve();
      let rest = "";
      for (let part = await reader.read(); !part.done; part = await reader.read()) rest += new TextDecoder().decode(part.value);
      expect(rest.trim().split("\n").map(line => JSON.parse(line))).toEqual([
        {matches: [{chat: "stuck@c.us", index: 0}]}, {complete: true, matches: []},
      ]);
    } finally {
      release.resolve();
      scan.kill();
      await scan.exited;
      gateway.stop(true);
      rmSync(home, {recursive: true, force: true});
    }
  });

  const talk = (count: number, last = "sample") =>
    Array.from({length: count}, (_, index) => ({id: String(index), body: index === count - 1 ? last : "other"}));

  test("a page shorter than the one asked for is not the end", async () => {
    const { keywordHistory } = await import("./waha");
    const chats = room(7);
    const messages = talk(7);
    const requests: string[] = [];
    const result = await keywordHistory({
      status: async () => "WORKING",
      overview: async (_limit, offset = 0) => { requests.push("chats " + offset); return chats.slice(offset, offset + 3); },
      messages: async (chat, _limit, {offset = 0} = {}) => {
        if (chat !== chats[6]!.id) return [];
        requests.push("messages " + offset);
        return messages.slice(offset, offset + 3);
      },
    }, ["sample", "absent"]);
    expect(result).toEqual({complete: true, matches: [{chat: chats[6]!.id, index: 0}]});
    expect(requests).toEqual(["chats 0", "chats 3", "chats 6", "messages 0", "messages 3", "messages 6", "messages 7", "chats 7"]);
  });

  test("a gateway that ignores the offset is never recorded as searched to the end", async () => {
    const { keywordHistory } = await import("./waha");
    const chats = room(500);
    const messages = talk(200);
    const requests = {overview: 0, messages: 0};
    const looked = {status: async () => "WORKING", overview: async (_limit: number, offset = 0) => chats.slice(offset),
      messages: async (_chat: string, _limit: number, {offset = 0} = {}) => messages.slice(offset)};
    const found = chats.map(chat => ({chat: chat.id, index: 0}));
    const chatsRepeat = {...looked, overview: async () => { requests.overview++; return chats; }};
    expect(await keywordHistory(chatsRepeat, ["sample", "absent"])).toEqual({complete: false, matches: found});
    const messagesRepeat = {...looked, messages: async () => { requests.messages++; return messages; }};
    expect(await keywordHistory(messagesRepeat, ["sample", "absent"])).toEqual({complete: false, matches: found});
    expect(requests).toEqual({overview: 2, messages: 1000});
    expect((await keywordHistory(looked, ["sample", "absent"])).complete).toBe(true);
  });

  test("rows that moved down a page while it was read are neither the end nor a repeated page", async () => {
    const { keywordHistory } = await import("./waha");
    const messages = talk(6);
    const arrivals = [{id: "new1", body: "other"}, {id: "new2", body: "other"}];
    const shifted = (arrived: number) => [...arrivals.slice(0, arrived), ...messages];
    const pages = [shifted(0).slice(0, 3), shifted(1).slice(3, 6), shifted(1).slice(6, 9), shifted(2).slice(7, 10)];
    const result = await keywordHistory({
      status: async () => "WORKING",
      overview: async (_limit, offset = 0) => offset ? [] : [{id: "a@c.us"}],
      messages: async () => pages.shift()!,
    }, ["sample", "absent"]);
    expect(result).toEqual({complete: true, matches: [{chat: "a@c.us", index: 0}]});
    expect(pages).toEqual([]);
  });

  test("a message without an id is searched and does not fail its chat", async () => {
    const { keywordHistory } = await import("./waha");
    const scan = (messages: object[]) => keywordHistory({
      status: async () => "WORKING",
      overview: async (_limit, offset = 0) => offset ? [] : [{id: "a@c.us"}],
      messages: async (_chat, _limit, {offset = 0} = {}) => messages.slice(offset) as WaMessage[],
    }, ["sample", "absent"]);
    const matches = [{chat: "a@c.us", index: 0}];
    expect(await scan([{body: "sample"}, {id: "one", body: "other"}])).toEqual({complete: true, matches});
    expect(await scan([{body: "sample"}])).toEqual({complete: false, matches});
    const capped = [[{id: "one", body: "other"}], [{body: "sample"}], []];
    expect(await keywordHistory({
      status: async () => "WORKING",
      overview: async (_limit, offset = 0) => offset ? [] : [{id: "a@c.us"}],
      messages: async () => capped.shift()! as WaMessage[],
    }, ["sample", "absent"])).toEqual({complete: false, matches});
  });
});

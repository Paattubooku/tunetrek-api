import CryptoJS from "crypto-js";
import { HttpResponse, http } from "msw";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { _streamStoreForTests, decryptMediaUrl, getStreams, rememberStreams } from "../../src/services/stream.js";
import { seen, server } from "../helpers.js";

const enc = (url: string) =>
  CryptoJS.DES.encrypt(url, CryptoJS.enc.Utf8.parse("38346591"), { mode: CryptoJS.mode.ECB, padding: CryptoJS.pad.Pkcs7 }).toString();
const URL96 = "https://aac.saavncdn.com/917/abc_96.mp4";
const song = (id: string, hq = true) => ({
  id,
  type: "song",
  more_info: { encrypted_media_url: enc(URL96), "320kbps": String(hq), duration: "181" },
});

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterAll(() => server.close());
beforeEach(() => {
  _streamStoreForTests.clear();
  seen.length = 0;
});

describe("decryptMediaUrl", () => {
  it("round-trips JioSaavn's DES-ECB encoding", () => {
    expect(decryptMediaUrl(enc(URL96))).toBe(URL96);
  });
  it("upgrades http to https", () => {
    expect(decryptMediaUrl(enc("http://aac.saavncdn.com/1/x_96.mp4"))).toBe("https://aac.saavncdn.com/1/x_96.mp4");
  });
  it("refuses anything that is not a saavncdn URL, and garbage", () => {
    expect(decryptMediaUrl(enc("https://evil.example.com/x_96.mp4"))).toBeNull();
    expect(decryptMediaUrl("not-base64!!")).toBeNull();
  });
});

describe("rememberStreams / getStreams", () => {
  it("builds 96/160/320 when the song has 320 kbps, and no 320 when it does not", async () => {
    rememberStreams({ songs: [song("a1"), song("b2", false)] });
    const { streams, missing } = await getStreams(["a1", "b2"]);
    expect(missing).toEqual([]);
    expect(streams[0]?.urls).toEqual({
      "96": URL96,
      "160": "https://aac.saavncdn.com/917/abc_160.mp4",
      "320": "https://aac.saavncdn.com/917/abc_320.mp4",
    });
    expect(streams[1]?.urls["320"]).toBeUndefined();
    expect(streams[0]?.durationSec).toBe(181);
    expect(seen.length).toBe(0); // pure memory hit
  });

  it("understands the radio payload shape", async () => {
    rememberStreams({ stationid: "st", 0: { song: song("r1") }, 1: { song: song("r2") } });
    expect((await getStreams(["r1", "r2"])).missing).toEqual([]);
  });

  it("fetches all misses in ONE song.getDetails call and reports unknown ids", async () => {
    server.use(
      http.get("https://www.jiosaavn.com/api.php", ({ request }) => {
        const u = new URL(request.url);
        seen.push({ call: u.searchParams.get("__call") ?? "", cookie: null, params: u.searchParams });
        return HttpResponse.json({ songs: [song("m1"), song("m2")] });
      }),
    );
    const r = await getStreams(["m1", "m2", "zz"]);
    expect(seen.filter((s) => s.call === "song.getDetails")).toHaveLength(1);
    expect(seen[0]?.params.get("pids")).toBe("m1,m2,zz");
    expect(r.streams.map((s) => s.id)).toEqual(["m1", "m2"]);
    expect(r.missing).toEqual(["zz"]);
    server.resetHandlers();
  });
});

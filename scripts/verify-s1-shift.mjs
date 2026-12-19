/**
 * verify-s1-shift.mjs ―― シフト S-1 の検証
 *
 *   1. index.html の「S-1 シフト 純ロジック」と admin.html の「S-1 シフト 管理 純ロジック」を抜き出して確かめる（エミュレータ不要）
 *   2. firestore.rules の shifts / shift_slots / shift_config をエミュレータで確かめる
 *      （同時登録で1件だけ・札だけの作成/削除の拒否・本人の日付/車の条件・管理者の代理・打刻区分を変えた人の取消 など）
 *
 * 実行:
 *   node scripts/verify-s1-shift.mjs --pure        # 1だけ
 *   firebase emulators:start --only firestore --project housemarket-map   # 別ターミナル（auth 付きでもよい）
 *   node scripts/verify-s1-shift.mjs               # 1＋2
 *
 * ※ 書き込み先は 127.0.0.1 のエミュレータだけ。本番には触れない。
 * ※ 2 は最初にエミュレータの Firestore を全部消してから始める（verify-t1-punch.mjs と同じ）。
 * ※ 本人の登録は「基準の月とその翌月・前日まで」なので、日付は実行した日（JST）から作る。受付開始日（openFrom）は今月の1日にして試す。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PROJECT = "housemarket-map";
const FS_HOST = process.env.FS_HOST || "127.0.0.1:8080";
const BASE = `http://${FS_HOST}/v1/projects/${PROJECT}/databases/(default)/documents`;
const DOCNAME = (p) => `projects/${PROJECT}/databases/(default)/documents/${p}`;

let ng = 0, okc = 0;
const ok = (l) => { okc++; console.log(`  ✔ ${l}`); };
const fail = (l, d) => { ng++; console.log(`  ★NG ${l}${d ? `\n       ${d}` : ""}`); };
const check = (c, l, d) => (c ? ok(l) : fail(l, d));
const eq = (a, b, l) => check(JSON.stringify(a) === JSON.stringify(b), l, `got ${JSON.stringify(a)} / want ${JSON.stringify(b)}`);

// ───────── 1. 純ロジック ─────────
function cut(file, from, to, names) {
  const html = fs.readFileSync(path.join(ROOT, file), "utf8");
  const i = html.indexOf(from), j = html.indexOf(to);
  if (i < 0 || j < 0) throw new Error(`${file} に純ロジックのマーカーが無い`);
  return new Function(html.slice(i, j) + `\nreturn { ${names.join(", ")} };`)();
}
const J = (s) => Date.parse(s + "+09:00");

function testPure() {
  console.log("\n[1] 純ロジック（index.html / admin.html から抜き出して実行）");
  const M = cut("index.html", "// ── ここから S-1 シフト 純ロジック", "// ── ここまで S-1 シフト 純ロジック",
    ["shiftYmd", "shiftAddMonth", "shiftMonthDays", "shiftMonths", "shiftOpenMessage", "shiftDayState", "shiftCanSelfCancel",
     "shiftCars", "shiftFreeCars", "shiftCarOptions", "shiftDefaultTimes", "shiftDayRows", "shiftTimeOptions", "shiftMD",
     "shiftVisibleMonths", "shiftFirstMonth"]);
  const o1 = { openFrom: "2026-11-01" }, o2 = { openFrom: "2027-01-01" };
  eq(M.shiftMonths(o1, J("2026-12-31T23:59:00")), ["2026-12", "2027-01"], "受付開始が過去なら当月と翌月（年またぎ）");
  eq(M.shiftMonths(o1, J("2027-01-01T00:00:00")), ["2027-01", "2027-02"], "JST の 1/1 0:00 で月が変わる");
  eq(M.shiftMonths(o2, J("2026-12-19T10:00:00")), ["2027-01", "2027-02"], "受付開始 1/1：12月中は1月と2月");
  eq(M.shiftMonths(o2, J("2027-01-05T10:00:00")), ["2027-01", "2027-02"], "受付開始 1/1：1月は1月と2月");
  eq(M.shiftMonths(o2, J("2027-02-01T00:00:00")), ["2027-02", "2027-03"], "受付開始 1/1：2月は2月と3月");
  eq(M.shiftMonths(null, J("2026-12-19T10:00:00")), ["2026-12", "2027-01"], "設定が無ければ当月と翌月");
  eq(M.shiftMonthDays("2027-02").length, 28, "2027年2月は28日");
  eq(M.shiftOpenMessage("2027-02-01"), "2月分から受付します", "受付開始前の案内は openFrom から作る");
  eq(M.shiftMD("2027-02-03"), "2/3（水）", "日付の表示（水曜）");
  const cfg = { openFrom: "2027-02-01", closedDays: ["2027-02-11"], cars: {
    "1": { label: "1号車", order: 1 }, "3": { label: "3号車", order: 2 }, "4": { label: "4号車", order: 3, stopDays: ["2027-02-10"] },
    "5": { label: "5号車", order: 4, preferred: "okuyama@hm.com" }, "9": { label: "9号車", order: 9, retired: true } } };
  const now = J("2027-01-20T10:00:00");
  eq(M.shiftDayState(cfg, "2027-01-20", now).why, "today", "当日は不可（店に連絡）");
  eq(M.shiftDayState(cfg, "2027-01-19", now).why, "past", "過去は不可");
  eq(M.shiftDayState(cfg, "2027-01-31", now).why, "before", "受付開始前（1月）は不可");
  eq(M.shiftDayState(cfg, "2027-02-03", now), { ok: true, why: "" }, "翌月の受付する日（水曜も可）");
  eq(M.shiftDayState(cfg, "2027-02-11", now).why, "closed", "受付しない日は不可");
  eq(M.shiftDayState(cfg, "2027-03-01", now).ok, true, "受付開始が翌月（2月）なら、1月のうちに3月分も可（基準の月＝2月）");
  eq(M.shiftDayState(cfg, "2027-04-01", now).why, "far", "基準の月の翌々月（4月）は不可");
  eq(M.shiftDayState(cfg, "2027-01-21", J("2027-01-20T23:59:59")).ok, false, "前日の 23:59 でも受付開始前は不可");
  eq(M.shiftDayState(cfg, "2027-02-01", J("2027-01-31T23:59:00")).ok, true, "前日の 23:59 まで登録できる");
  eq(M.shiftDayState(cfg, "2027-02-01", J("2027-02-01T00:00:00")).why, "today", "その日の 0:00（JST）から当日扱い");
  eq([M.shiftCanSelfCancel("2027-02-11", now), M.shiftCanSelfCancel("2027-01-20", now)], [true, false], "取消は前日まで（受付しない日でも）");
  eq(M.shiftCars(cfg).map(c => c.id), ["1", "3", "4", "5", "9"], "号車は並び順");
  const sh = [{ date: "2027-02-10", car: "1", email: "a@x" }];
  eq(M.shiftFreeCars(cfg, "2027-02-10", sh).map(c => c.id), ["3", "5"], "空き号車：使っている・停止日・使用終了を除く");
  const free = M.shiftFreeCars(cfg, "2027-02-03", []);
  const allCars = [{ id: "1", text: "1号車" }, { id: "3", text: "3号車" }, { id: "4", text: "4号車" }, { id: "5", text: "5号車" }];
  eq(M.shiftCarOptions(free, "okuyama@hm.com", null), { options: allCars, selected: "5" },
    "優先する人：号車の順のまま、自分の車が空いていれば最初から選ぶ");
  eq(M.shiftCarOptions(free, "a@x", null), { options: allCars, selected: null },
    "ほかの人：号車の順・「（奥山さん優先）」は出さない・最初は未選択");
  const only5 = M.shiftFreeCars(cfg, "2027-02-03", [{ date: "2027-02-03", car: "1" }, { date: "2027-02-03", car: "3" }, { date: "2027-02-03", car: "4" }]);
  eq(M.shiftCarOptions(only5, "a@x", null), { options: [{ id: "5", text: "5号車" }], selected: null }, "優先の車しか空いていなくても最初は未選択（選べば登録できる）");
  eq(M.shiftCarOptions(free, "okuyama@hm.com", "3").selected, "3", "変更のときは今の車を選んだ状態");
  const no5 = M.shiftFreeCars(cfg, "2027-02-03", [{ date: "2027-02-03", car: "5" }]);
  eq(M.shiftCarOptions(no5, "okuyama@hm.com", null).selected, null, "優先する人でも、自分の車が埋まっていれば未選択");
  // 出す月・最初に開く月（openFrom 2027-01-01＝本番の名古屋と同じ）
  const c1 = { openFrom: "2027-01-01", closedDays: [], cars: cfg.cars };
  eq(M.shiftVisibleMonths(c1, J("2026-12-19T10:00:00")), ["2027-01", "2027-02"], "年末：受付開始前の12月は出さず、1月と2月");
  eq(M.shiftFirstMonth(c1, J("2026-12-19T10:00:00"), ["2027-01", "2027-02"]), "2027-01", "年末：1月が最初に開く");
  const dec = J("2026-12-19T10:00:00");
  eq([M.shiftDayState(c1, "2027-01-05", dec).ok, M.shiftDayState(c1, "2027-02-26", dec).ok], [true, true], "12月に1月分・2月分を登録できる");
  eq(M.shiftDayState(c1, "2026-12-25", dec).why, "before", "12月に12月分は不可（受付開始前）");
  eq(M.shiftDayState(c1, "2027-03-01", dec).why, "far", "12月に3月分は不可");
  const jan = J("2027-01-05T10:00:00");
  eq([M.shiftDayState(c1, "2027-01-06", jan).ok, M.shiftDayState(c1, "2027-02-28", jan).ok, M.shiftDayState(c1, "2027-03-01", jan).why],
    [true, true, "far"], "1月に入ったら1月分・2月分は可、3月分は不可");
  eq([M.shiftDayState(c1, "2027-03-31", J("2027-02-02T10:00:00")).ok, M.shiftDayState(c1, "2027-04-01", J("2027-02-02T10:00:00")).why],
    [true, "far"], "2月に入ったら3月分まで（4月分は不可）");
  eq(M.shiftVisibleMonths(c1, J("2027-01-05T10:00:00")), ["2027-01", "2027-02"], "1月に入ったら1月と2月");
  eq(M.shiftFirstMonth(c1, J("2027-01-05T10:00:00"), ["2027-01", "2027-02"]), "2027-01", "当月に登録できる日があれば当月から");
  eq(M.shiftFirstMonth(c1, J("2027-01-31T10:00:00"), ["2027-01", "2027-02"]), "2027-02", "月末日（当月にもう登録できる日がない）は翌月から");
  eq(M.shiftFirstMonth({ ...c1, closedDays: ["2027-01-31"] }, J("2027-01-30T10:00:00"), ["2027-01", "2027-02"]), "2027-02", "残りが受付しない日だけでも翌月から");
  eq(M.shiftVisibleMonths({ ...c1, openFrom: "2027-03-01" }, J("2027-01-05T10:00:00")), ["2027-03", "2027-04"], "受付開始がもっと先なら、その月と翌月");
  eq(M.shiftVisibleMonths({ closedDays: [], cars: {} }, J("2027-01-05T10:00:00")), [], "受付開始日が無い設定なら出す月なし（案内だけ）");
  eq(M.shiftDefaultTimes(null), { start: "09:00", end: "15:00" }, "時刻の初回の初期値 9:00〜15:00");
  eq(M.shiftDefaultTimes({ start: "08:30", end: "17:15" }), { start: "08:30", end: "17:15" }, "前回登録した時刻");
  eq(M.shiftDefaultTimes({ start: "17:00", end: "09:00" }), { start: "09:00", end: "15:00" }, "おかしい前回値は使わない");
  eq([M.shiftTimeOptions()[0], M.shiftTimeOptions()[1], M.shiftTimeOptions().slice(-1)[0]], ["06:00", "06:15", "22:00"], "15分刻み");
  eq(["07:00", "14:00"].map(x => M.shiftTimeOptions().includes(x)), [true, true], "時間の選択肢に 7:00〜14:00 が含まれる");
  eq(M.shiftDayRows(cfg, "2027-02-03", [
    { date: "2027-02-03", car: null, start: "10:00", email: "d2" }, { date: "2027-02-03", car: "5", start: "09:00", email: "o" },
    { date: "2027-02-03", car: "1", start: "09:00", email: "a" }, { date: "2027-02-03", car: null, start: "08:00", email: "d1" }]).map(s => s.email),
    ["a", "o", "d1", "d2"], "その日の並び：号車順 → 直行は開始順");

  const A = cut("admin.html", "// ── ここから S-1 シフト 管理 純ロジック", "// ── ここまで S-1 シフト 管理 純ロジック",
    ["shWeeks", "shExpandStops", "shCars", "shIsTest", "shWarnings", "shPrintPlan", "shPrintGeom", "shPrintSmallPt", "shPrintMaxNamePt"]);
  const feb = A.shWeeks("2027-02");
  eq([feb.length, feb[0][0], feb[3][6]], [4, "2027-02-01", "2027-02-28"], "月曜始まり：2027年2月は4週（2/1 が月曜）");
  const may = A.shWeeks("2027-05");
  eq([may.length, may[0][0], may[5][0]], [6, "2027-04-26", "2027-05-31"], "6週ある月（2027年5月）");
  eq(A.shWeeks("2027-01")[0][0], "2026-12-28", "週の頭は月曜（年またぎ）");
  eq(A.shExpandStops([{ from: "2027-02-27", to: "2027-03-02" }, { from: "2027-03-01", to: "2027-03-01" }]),
    ["2027-02-27", "2027-02-28", "2027-03-01", "2027-03-02"], "停止期間を日付に展開（重なりは1つ）");
  eq(A.shExpandStops([{ from: "2027-03-02", to: "2027-03-01" }, { from: "", to: "2027-03-01" }]), [], "おかしい期間は捨てる");
  eq([A.shIsTest("test@hm.com", "x"), A.shIsTest("ztest@hm.com", ""), A.shIsTest("a@hm.com", "テスト太郎"), A.shIsTest("a@test.com", "山田")],
    [true, true, true, false], "テスト用アカウントの判定（勤怠と同じ）");
  const wcfg = { closedDays: ["2027-02-11"], cars: { "1": { label: "1号車" }, "4": { label: "4号車", stopDays: ["2027-02-10"] }, "9": { label: "9号車", retired: true } } };
  eq(A.shWarnings(wcfg, [
    { date: "2027-02-12", car: "9", email: "a" }, { date: "2027-02-10", car: "4", email: "b" }, { date: "2027-02-11", car: null, email: "c" },
    { date: "2027-02-01", car: "9", email: "old" }, { date: "2027-02-13", car: "7", email: "d" }], "2027-02-05", e => e),
    ["停止中の4号車に登録があります：2/10 b", "受付しない日に登録があります：2/11 c", "使用終了の9号車に登録があります：2/12 a", "設定に無い号車（7）の登録があります：2/13 d"],
    "先の登録の警告（使用終了・停止日・受付しない日・設定に無い車。過去は出さない）");
  const pcfg = { cars: { "1": { label: "1号車", order: 1 }, "3": { label: "3号車", order: 2 }, "9": { label: "9号車", order: 9, retired: true } } };
  const pp = A.shPrintPlan(pcfg, [{ date: "2027-02-03", car: null }, { date: "2027-02-03", car: null }, { date: "2027-02-04", car: null }, { date: "2027-03-01", car: "9" }], "2027-02");
  eq([pp.cars.map(c => c.id), pp.unknown, pp.directRows, pp.rows], [["1", "3"], [], 2, 4], "印刷の行：使用終了の車は出さない／直行はいちばん多い日の人数");
  eq(A.shPrintPlan(pcfg, [{ date: "2027-02-05", car: "9" }, { date: "2027-02-06", car: "7" }], "2027-02").rows, 5,
    "印刷の行：その月に登録が残る使用終了の車・設定に無い車は出す／直行は登録が無くても1行");
  eq([A.shPrintGeom(4, 6).cellMm, A.shPrintGeom(5, 6).cellMm, A.shPrintGeom(6, 6).cellMm], [64.5, 51.6, 43], "印刷の1マス：A3横の高さを週数で割る");
  eq(A.shPrintGeom(5, 6).rowMm, 7.68, "印刷の1行：日付の帯を除いて行数で均等に割る");
  eq([A.shPrintSmallPt(16), A.shPrintSmallPt(8), A.shPrintSmallPt(30)], [9.5, 7, 11], "号車・時間の文字：名前の6割（7〜11pt）");
  eq([A.shPrintMaxNamePt(7.68, false), A.shPrintMaxNamePt(7.68, true)], [17, 10.5], "行の高さで決まる名前の上限（1行／2行）");
}

// ───────── 2. ルール（エミュレータ） ─────────
const b64u = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
function tok(uid, email) {
  const now = Math.floor(Date.now() / 1000);
  return `${b64u({ alg: "none", kid: "x", typ: "JWT" })}.${b64u({
    iss: `https://securetoken.google.com/${PROJECT}`, aud: PROJECT, sub: uid, user_id: uid, email, email_verified: true,
    auth_time: now, iat: now, exp: now + 3600, firebase: { identities: { email: [email] }, sign_in_provider: "password" },
  })}.`;
}
const U = {
  s1: { uid: "s1", email: "surv1@example.test", name: "調査員1", punchType: "office" },
  s2: { uid: "s2", email: "surv2@example.test", name: "調査員2", punchType: "office" },
  ok: { uid: "ok", email: "okuyama-emu@example.test", name: "奥山 役", punchType: "office" },   // 5号車の優先する人の役
  dr: { uid: "dr", email: "direct1@example.test", name: "直行1", punchType: "direct" },
  nn: { uid: "nn", email: "none1@example.test", name: "打刻なし1", punchType: "none" },
  ks: { uid: "ks", email: "kyoto-s@example.test", name: "京都調査員", punchType: "office", branch: "京都" },
  an: { uid: "an", email: "admin-n@example.test", name: "名古屋管理", admin: true },
  ak: { uid: "ak", email: "admin@kyoto.test", name: "京都管理", branch: "京都", admin: true },
  aa: { uid: "aa", email: "allstore@housemarket.com", name: "全店管理", admin: true },
};
for (const k of Object.keys(U)) U[k].token = tok(U[k].uid, U[k].email);
const OWNER = "owner";

async function api(url, { method = "GET", body, token } = {}) {
  const res = await fetch(url, { method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text };
}
function val(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === "string") return { stringValue: v };
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(val) } };
  if (typeof v === "object") return { mapValue: { fields: fields(v) } };
  throw new Error("型");
}
const fields = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, val(v)]));
// 1回の書き込み（一括・どれか1つでも拒否なら全部入らない）。set は上書き（無ければ作る）＝SDK の tx.set と同じ。
//   {set: path, data, now: ["updatedAt"]} / {del: path}
function commit(token, ops) {
  const writes = ops.map(o => o.del
    ? { delete: DOCNAME(o.del) }
    : { update: { name: DOCNAME(o.set), fields: fields(o.data) },
        ...(o.now && o.now.length ? { updateTransforms: o.now.map(f => ({ fieldPath: f, setToServerValue: "REQUEST_TIME" })) } : {}) });
  return api(`${BASE}:commit`, { method: "POST", token, body: { writes } });
}
const seed = (p, data) => commit(OWNER, [{ set: p, data }]);
const get = (token, p) => api(`${BASE}/${p}`, { token });
async function q(token, coll, filters) {
  const where = { compositeFilter: { op: "AND", filters: filters.map(([f, op, v]) => ({ fieldFilter: { field: { fieldPath: f }, op, value: val(v) } })) } };
  return api(`${BASE}:runQuery`, { method: "POST", token, body: { structuredQuery: { from: [{ collectionId: coll }], where } } });
}
const allow = (r, l) => check(r.status === 200, `許可: ${l}`, `status=${r.status} ${r.text.slice(0, 200)}`);
const deny = (r, l) => check(r.status === 403, `拒否: ${l}`, `status=${r.status} ${r.text.slice(0, 200)}`);

const JST = 9 * 3600e3;
const ymd = (ms) => new Date(ms + JST).toISOString().slice(0, 10);
const TODAY = ymd(Date.now());
const addD = (d, n) => new Date(Date.parse(d + "T00:00:00Z") + n * 86400e3).toISOString().slice(0, 10);
const ym = (d) => d.slice(0, 7);
const addM = (m, n) => { const t = Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7)) - 1 + n; return Math.floor(t / 12) + "-" + String(t % 12 + 1).padStart(2, "0"); };
const THIS_M = ym(TODAY), NEXT_M = addM(THIS_M, 1);
// 当月か翌月で、明日以降の日を順に配る（受付しない日・停止日はテストごとに別に作る）
let dayCursor = addD(TODAY, 1);
const nextDay = () => { const d = dayCursor; dayCursor = addD(dayCursor, 1); if (ym(d) > NEXT_M) throw new Error("日付が足りない"); return d; };
const B = "名古屋";
const shiftP = (date, email) => `shifts/${date}_${email}`;
const slotP = (date, car, b = B) => `shift_slots/${b}_${date}_${car}`;
const shiftData = (u, date, car, over = {}) => ({
  branch: u.branch || B, date, email: u.email, mode: u.punchType === "direct" ? "direct" : "office",
  car, start: "09:00", end: "15:00", by: u.email, ...over,
});
// 登録（本体＋札）
function register(writer, who, date, car, over = {}) {
  const d = shiftData(who, date, car, { by: writer.email, ...over });
  const ops = [{ set: shiftP(date, who.email), data: d, now: ["updatedAt"] }];
  if (car) ops.push({ set: slotP(date, car, d.branch), data: { branch: d.branch, date, car, email: who.email } });
  return commit(writer.token, ops);
}
// 号車の変更（本体の書き換え＋新しい札＋古い札を消す）
function changeCar(writer, who, date, from, to, { dropOld = true } = {}) {
  const ops = [{ set: shiftP(date, who.email), data: shiftData(who, date, to, { by: writer.email }), now: ["updatedAt"] },
    { set: slotP(date, to), data: { branch: B, date, car: to, email: who.email } }];
  if (dropOld) ops.push({ del: slotP(date, from) });
  return commit(writer.token, ops);
}
function cancel(writer, who, date, car) {
  const ops = [{ del: shiftP(date, who.email) }];
  if (car) ops.push({ del: slotP(date, car) });
  return commit(writer.token, ops);
}
const exists = async (p) => (await get(OWNER, p)).status === 200;

async function testRules() {
  console.log("\n[2] firestore.rules（エミュレータ）");
  const ping = await fetch(`http://${FS_HOST}/`).catch(() => null);
  if (!ping) { fail("エミュレータに繋がらない（firebase emulators:start --only firestore）"); return; }
  await api(`http://${FS_HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: "DELETE", token: OWNER });

  for (const u of Object.values(U)) {
    const d = { name: u.name, branch: u.branch || B };
    if (u.punchType) d.punchType = u.punchType;
    await seed(`displayNames/${u.email}`, d);
    if (u.admin) await seed(`admins/${u.uid}`, { note: "seed" });
  }
  const D_STOP = nextDay(), D_CLOSED = nextDay();
  const cfg = { openFrom: THIS_M + "-01", closedDays: [D_CLOSED], cars: {
    "1": { label: "1号車", order: 1, preferred: null, retired: false, stops: [], stopDays: [] },
    "3": { label: "3号車", order: 2, preferred: null, retired: false, stops: [], stopDays: [] },
    "4": { label: "4号車", order: 3, preferred: null, retired: false, stops: [{ from: D_STOP, to: D_STOP, memo: "車検" }], stopDays: [D_STOP] },
    "5": { label: "5号車", order: 4, preferred: U.ok.email, retired: false, stops: [], stopDays: [] },
    "9": { label: "9号車", order: 9, preferred: null, retired: true, retiredAt: TODAY, stops: [], stopDays: [] } } };
  await seed(`shift_config/${B}`, cfg);

  console.log("  -- 本人の登録");
  const D1 = nextDay();
  allow(await register(U.s1, U.s1, D1, "1"), "調査員が明日以降・空いている車を登録（本体＋札）");
  check(await exists(slotP(D1, "1")), "札ができている");
  deny(await register(U.s2, U.s2, D1, "1"), "同じ日・同じ車を別の人が登録（札の上書きになる）");
  deny(await register(U.s1, U.s1, D1, "3", { start: "10:00" }), "1人1日1件：同じ日に2台目（本体の号車を変えず札だけ増やす形）");
  allow(await register(U.dr, U.dr, D1, null), "直行の人は号車なしで登録");
  deny(await register(U.dr, U.dr, nextDay(), "3"), "直行の人が号車ありで登録");
  deny(await register(U.s2, U.s2, nextDay(), null, { mode: "office" }), "事務所の人が号車なしで登録");
  const DN = nextDay();
  deny(await commit(U.s2.token, [{ set: shiftP(DN, U.s2.email), data: shiftData(U.s2, DN, "3"), now: ["updatedAt"] }]), "号車ありの本体だけ（札なし）");

  console.log("  -- 札だけの作成・削除");
  const D2 = nextDay();
  deny(await commit(U.s2.token, [{ set: slotP(D2, "3"), data: { branch: B, date: D2, car: "3", email: U.s2.email } }]), "調査員が札だけ作る");
  deny(await commit(U.an.token, [{ set: slotP(D2, "3"), data: { branch: B, date: D2, car: "3", email: U.s2.email } }]), "管理者が札だけ作る");
  deny(await commit(U.s1.token, [{ del: slotP(D1, "1") }]), "調査員が自分の札だけ消す（本体は1号車のまま）");
  deny(await commit(U.an.token, [{ del: slotP(D1, "1") }]), "管理者が札だけ消す");
  deny(await commit(U.s1.token, [{ set: slotP(D1, "1"), data: { branch: B, date: D1, car: "1", email: U.s1.email } }]), "自分の札を上書き（札の update は誰もできない）");
  deny(await commit(U.s1.token, [{ del: shiftP(D1, U.s1.email) }]), "本体だけ消す（札が残る）");
  check(await exists(slotP(D1, "1")) && await exists(shiftP(D1, U.s1.email)), "拒否のあと、本体と札はそのまま");

  console.log("  -- 同時登録（同じ日・同じ車を2人が同時に。20回）");
  const DC = nextDay();
  let one = 0;
  for (let i = 0; i < 20; i++) {
    const [a, b] = await Promise.all([register(U.s1, U.s1, DC, "3"), register(U.s2, U.s2, DC, "3")]);
    const okN = [a, b].filter(r => r.status === 200).length;
    const sA = await exists(shiftP(DC, U.s1.email)), sB = await exists(shiftP(DC, U.s2.email));
    if (okN === 1 && sA !== sB) one++;
    else console.log(`     ${i + 1}回目：成功 ${okN}件・本体 s1=${sA} s2=${sB}・${a.status}/${b.status}`);
    // 次の回のために片付け（ルールを迂回）
    await commit(OWNER, [{ del: shiftP(DC, U.s1.email) }, { del: shiftP(DC, U.s2.email) }, { del: slotP(DC, "3") }]);
  }
  eq(one, 20, "20回とも、ちょうど1人だけが入る");
  // 管理者の代理と調査員が同時に
  let one2 = 0;
  for (let i = 0; i < 10; i++) {
    const [a, b] = await Promise.all([register(U.an, U.s2, DC, "3"), register(U.s1, U.s1, DC, "3")]);
    if ([a, b].filter(r => r.status === 200).length === 1) one2++;
    await commit(OWNER, [{ del: shiftP(DC, U.s1.email) }, { del: shiftP(DC, U.s2.email) }, { del: slotP(DC, "3") }]);
  }
  eq(one2, 10, "管理者の代理と調査員が同時でも、10回とも1人だけ");

  console.log("  -- 5号車（優先する人がいる車）");
  const D5 = nextDay();
  allow(await register(U.s1, U.s1, D5, "5"), "奥山さん以外も5号車を登録できる");
  deny(await register(U.ok, U.ok, D5, "5"), "先に登録があれば、奥山さん本人も上書きできない");
  deny(await register(U.an, U.ok, D5, "5"), "管理者の代理でも、埋まっている5号車は上書きできない");
  allow(await register(U.ok, U.ok, nextDay(), "5"), "奥山さんは空いている5号車を登録できる");
  allow(await register(U.an, U.ok, nextDay(), "5"), "管理者は奥山さんの代理で5号車を登録できる");
  deny(await register(U.an, U.s2, D1, "1"), "管理者の代理でも、埋まっている車（1号車）は上書きできない");

  console.log("  -- 本人の日付・車の条件");
  const YESTERDAY = addD(TODAY, -1);
  deny(await register(U.s2, U.s2, TODAY, "4"), "当日は登録できない");
  deny(await register(U.s2, U.s2, YESTERDAY, "4"), "過去は登録できない");
  deny(await register(U.s2, U.s2, D_STOP, "4"), "停止中の車（4号車の停止日）");
  allow(await register(U.s2, U.s2, D_STOP, "3"), "停止日でもほかの車は登録できる");
  deny(await register(U.s1, U.s1, nextDay(), "9"), "使用終了の車（9号車）");
  deny(await register(U.s1, U.s1, D_CLOSED, "1"), "受付しない日");
  deny(await register(U.s1, U.s1, addM(THIS_M, 2) + "-05", "1"), "翌々月");
  deny(await register(U.s1, U.s2, nextDay(), "1"), "他人の分を登録");
  deny(await register(U.nn, { ...U.nn, punchType: "office" }, nextDay(), "1"), "打刻区分 none の人");
  deny(await register(U.ks, U.ks, nextDay(), "1"), "京都の人（京都にはシフトの設定が無い）");
  deny(await register(U.ks, { ...U.ks, branch: B }, nextDay(), "1"), "京都の人が名古屋として登録");
  deny(await register(U.s1, U.s1, nextDay(), "1", { start: "15:00", end: "09:00" }), "終わりが始まりより前");
  deny(await register(U.s1, U.s1, nextDay(), "1", { mode: "direct" }), "区分を偽る（office の人が direct）");
  deny(await register(U.s1, U.s1, nextDay(), "1", { by: U.s2.email }), "by が自分でない");
  const DX = nextDay();
  deny(await commit(U.s1.token, [{ set: `shifts/${DX}_x`, data: shiftData(U.dr, DX, null, { by: U.s1.email, email: U.s1.email }), now: ["updatedAt"] }]), "doc ID が日付_メールでない");
  // 受付開始前
  const early = nextDay();
  await seed(`shift_config/${B}`, { ...cfg, openFrom: addD(early, 1) });
  deny(await register(U.s1, U.s1, early, "1"), "受付開始日（openFrom）より前");
  allow(await register(U.an, U.s1, early, "1"), "受付開始日より前でも管理者の代理はできる");
  await seed(`shift_config/${B}`, cfg);
  // 受付開始が来月（いまの名古屋＝12月に受付開始 1/1 と同じ形）：基準の月は来月 → 来月と再来月まで
  console.log("  -- 受付開始が来月のとき（基準の月＝来月）");
  await seed(`shift_config/${B}`, { ...cfg, openFrom: NEXT_M + "-01" });
  const M2 = addM(THIS_M, 2) + "-05", M3 = addM(THIS_M, 3) + "-05", NM = NEXT_M + "-20";
  allow(await register(U.dr, U.dr, NM, null), "来月分を登録できる");
  allow(await register(U.dr, U.dr, M2, null), "再来月分も登録できる（基準の月の翌月）");
  deny(await register(U.dr, U.dr, M3, null), "その次の月は登録できない");
  const thisDay = addD(TODAY, 1);
  if (ym(thisDay) === THIS_M) deny(await register(U.dr, U.dr, thisDay, null), "今月分は登録できない（受付開始前）");
  allow(await cancel(U.dr, U.dr, M2, null), "再来月分の取消もできる");
  await commit(OWNER, [{ del: shiftP(NM, U.dr.email) }]);
  await seed(`shift_config/${B}`, cfg);
  deny(await register(U.dr, U.dr, M2, null), "受付開始が過去（今月）に戻すと、再来月分は登録できない");

  console.log("  -- 本人の変更・取消");
  allow(await commit(U.s1.token, [{ set: shiftP(D1, U.s1.email), data: shiftData(U.s1, D1, "1", { start: "08:30" }), now: ["updatedAt"] }]), "自分の時刻を変える（号車そのまま）");
  allow(await changeCar(U.s1, U.s1, D1, "1", "3"), "号車を変える（本体＋新しい札＋古い札を消す）");
  check(!(await exists(slotP(D1, "1"))) && await exists(slotP(D1, "3")), "古い札が消え、新しい札がある");
  deny(await changeCar(U.s1, U.s1, D1, "3", "4", { dropOld: false }), "号車を変えて古い札を残す");
  deny(await commit(U.s2.token, [{ set: shiftP(D1, U.s1.email), data: shiftData(U.s1, D1, "3", { by: U.s2.email }), now: ["updatedAt"] }]), "他人の登録を変える");
  deny(await cancel(U.s2, U.s1, D1, "3"), "他人の登録を取り消す");
  // 当日の登録（ルールを迂回して置く）
  await commit(OWNER, [{ set: shiftP(TODAY, U.s1.email), data: { ...shiftData(U.s1, TODAY, "1"), updatedAt: null } },
    { set: slotP(TODAY, "1"), data: { branch: B, date: TODAY, car: "1", email: U.s1.email } }]);
  deny(await commit(U.s1.token, [{ set: shiftP(TODAY, U.s1.email), data: shiftData(U.s1, TODAY, "1", { end: "16:00" }), now: ["updatedAt"] }]), "当日の自分の登録を変える");
  deny(await cancel(U.s1, U.s1, TODAY, "1"), "当日の自分の登録を取り消す");
  allow(await cancel(U.an, U.s1, TODAY, "1"), "当日の登録も管理者は取り消せる");
  allow(await cancel(U.s1, U.s1, D1, "3"), "明日以降の自分の登録を取り消す（本体＋札）");
  check(!(await exists(slotP(D1, "3"))), "取り消すと札も消える");

  console.log("  -- 管理者の代理");
  const DA = nextDay();
  allow(await register(U.an, U.s2, DA, "4"), "名古屋の管理者が代理で登録");
  allow(await register(U.an, U.s1, YESTERDAY, "1"), "管理者は過去の日も代理で登録できる");
  allow(await register(U.an, U.s1, D_CLOSED, "1"), "管理者は受付しない日も代理で登録できる");
  allow(await register(U.an, U.ok, D_STOP, "4"), "管理者は停止日の車も代理で登録できる");
  deny(await register(U.an, U.s1, nextDay(), "9"), "管理者でも使用終了の車は新しく登録できない");
  deny(await register(U.an, { ...U.nn, punchType: "office" }, nextDay(), "1"), "管理者でも打刻区分 none の人の新しい登録はできない");
  deny(await register(U.ak, U.s1, nextDay(), "1"), "京都の管理者が名古屋の分を登録");
  allow(await register(U.aa, U.s1, nextDay(), "1"), "全店扱いの管理者は名古屋の分を登録できる");
  // 打刻区分を none に変えた人の先の登録 → 管理者が変更・取消でき、車がまた空く
  await seed(`displayNames/${U.s2.email}`, { name: U.s2.name, branch: B, punchType: "none" });
  allow(await commit(U.an.token, [{ set: shiftP(DA, U.s2.email), data: shiftData(U.s2, DA, "4", { by: U.an.email, end: "14:00" }), now: ["updatedAt"] }]), "none に変えた人の登録を管理者が変える");
  deny(await commit(U.s2.token, [{ set: shiftP(DA, U.s2.email), data: shiftData(U.s2, DA, "4", { end: "13:00" }), now: ["updatedAt"] }]), "none に変えた本人は変えられない");
  allow(await cancel(U.an, U.s2, DA, "4"), "none に変えた人の登録を管理者が取り消す");
  allow(await register(U.s1, U.s1, DA, "4"), "取り消した車（4号車）がまた空き、別の人が登録できる");
  await seed(`displayNames/${U.s2.email}`, { name: U.s2.name, branch: B, punchType: "office" });
  // office → direct に変えた人の号車つきの登録も、管理者が取り消せる
  const DD = nextDay();
  allow(await register(U.an, U.s2, DD, "1"), "（準備）office の人の登録");
  await seed(`displayNames/${U.s2.email}`, { name: U.s2.name, branch: B, punchType: "direct" });
  allow(await cancel(U.an, U.s2, DD, "1"), "office→direct に変えた人の号車つきの登録を管理者が取り消す");
  await seed(`displayNames/${U.s2.email}`, { name: U.s2.name, branch: B, punchType: "office" });
  // 使用終了にした車の既存の登録は、管理者が時刻を直せる（号車はそのまま）
  const DR = nextDay();
  await commit(OWNER, [{ set: shiftP(DR, U.s1.email), data: { ...shiftData(U.s1, DR, "9"), updatedAt: null } },
    { set: slotP(DR, "9"), data: { branch: B, date: DR, car: "9", email: U.s1.email } }]);
  allow(await commit(U.an.token, [{ set: shiftP(DR, U.s1.email), data: shiftData(U.s1, DR, "9", { by: U.an.email, end: "12:00" }), now: ["updatedAt"] }]), "使用終了の車の既存の登録を管理者が直す");
  deny(await commit(U.s1.token, [{ set: shiftP(DR, U.s1.email), data: shiftData(U.s1, DR, "9", { end: "13:00" }), now: ["updatedAt"] }]), "使用終了の車の登録を本人は変えられない");
  allow(await cancel(U.s1, U.s1, DR, "9"), "使用終了の車の登録を本人は取り消せる（前日まで）");

  console.log("  -- 読む");
  allow(await q(U.s1.token, "shifts", [["branch", "EQUAL", B], ["date", "GREATER_THAN_OR_EQUAL", THIS_M + "-01"]]), "名古屋の調査員が名古屋のシフトを読む");
  deny(await q(U.ks.token, "shifts", [["branch", "EQUAL", B]]), "京都の人が名古屋のシフトを読む");
  allow(await q(U.ks.token, "shifts", [["branch", "EQUAL", "京都"]]), "京都の人が京都のシフトを読む（0件）");
  { const r = await get(U.s1.token, slotP(nextDay(), "1"));
    check(r.status === 404, "許可: まだ無い札を読む（登録前の確認。読めて「無い」＝404）", `status=${r.status}`);
    const r2 = await get(U.ks.token, slotP(D5, "5"));
    check(r2.status === 403, "拒否: 京都の人が名古屋の札を読む", `status=${r2.status}`); }
  allow(await get(U.s1.token, `shift_config/${B}`), "名古屋の調査員が名古屋の設定を読む");
  deny(await get(U.ks.token, `shift_config/${B}`), "京都の人が名古屋の設定を読む");

  console.log("  -- 設定（shift_config）");
  allow(await commit(U.an.token, [{ set: `shift_config/${B}`, data: { ...cfg, updatedBy: U.an.email }, now: ["updatedAt"] }]), "名古屋の管理者が設定を書く");
  deny(await commit(U.ak.token, [{ set: `shift_config/${B}`, data: cfg }]), "京都の管理者が名古屋の設定を書く");
  deny(await commit(U.s1.token, [{ set: `shift_config/${B}`, data: cfg }]), "調査員が設定を書く");
  deny(await commit(U.an.token, [{ set: `shift_config/${B}`, data: { ...cfg, memo: "x" } }]), "決めた項目以外を足す");
  deny(await commit(U.an.token, [{ del: `shift_config/${B}` }]), "管理者が設定を消す");
}

(async () => {
  testPure();
  if (!process.argv.includes("--pure")) await testRules();
  console.log(`\n結果: OK ${okc} / NG ${ng}`);
  process.exit(ng ? 1 : 0);
})();

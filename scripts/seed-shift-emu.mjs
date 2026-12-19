/**
 * seed-shift-emu.mjs ―― シフト（S-1）を画面で確かめるためのダミーを「エミュレータにだけ」入れる
 *
 *   前提：firebase emulators:start --only auth,firestore --project housemarket-map（Auth :9099 / Firestore :8080）
 *   実行：node scripts/seed-shift-emu.mjs
 *   画面：http://localhost:8000/index.html?emu=1&authEmu=1 ／ http://localhost:8000/admin.html?emu=1&authEmu=1
 *
 * 【安全装置】通信先は 127.0.0.1 の Auth・Firestore エミュレータだけ。本番のエンドポイントへ向ける経路を持たない。
 * 【このリポジトリは Public】ダミーのメール（@example.test）とダミーのパスワードだけを置く。
 * 【破壊的】Auth エミュレータの全アカウントと Firestore エミュレータの全データを消してから入れ直す。
 *
 * 入れるもの
 *   - 役：調査員A・調査員B（office）／奥山さん役（office・5号車の優先する人）／直行役（direct）／
 *          打刻なし（none）／京都の調査員（office・京都）／管理者（名古屋）／テスト用（test を含むメール・office）
 *   - shift_config/名古屋：1・3・4・5号車（5号車の優先＝奥山さん役）。受付開始は今月の1日（確かめるため。本番は 2027-02-01）
 *     4号車は明後日が停止日（車検）、3日後は受付しない日
 *   - punch_sites/名古屋（打刻バーの判定用）
 *   - 見本の登録：今月・翌月に数件、テスト用の登録1件（表・印刷に出ない確認用）、
 *     2027年5月（6週ある月）は毎日4台＋直行2人で埋める（A3横1枚の確認用）
 */
const PROJECT = "housemarket-map";
const FS = "127.0.0.1:8080", AUTH = "127.0.0.1:9099";
const PASSWORD = "emu-shift-pass-0000";   // エミュレータ専用のダミー
const B = "名古屋";

const ROLES = [
  { key: "a", uid: "emu-shift-a", email: "emu-surv-a@example.test", name: "調査員 A太郎", punchType: "office", order: 1 },
  { key: "b", uid: "emu-shift-b", email: "emu-surv-b@example.test", name: "調査員 B子", punchType: "office", order: 2 },
  { key: "ok", uid: "emu-shift-ok", email: "emu-okuyama@example.test", name: "奥山 役", punchType: "office", order: 3 },
  { key: "dr", uid: "emu-shift-dr", email: "emu-direct@example.test", name: "直行 役", punchType: "direct", order: 4 },
  { key: "nn", uid: "emu-shift-nn", email: "emu-none@example.test", name: "打刻なし 役", punchType: "none", order: 5 },
  { key: "ky", uid: "emu-shift-ky", email: "emu-kyoto@example.test", name: "京都 役", punchType: "office", branch: "京都", order: 6 },
  { key: "ad", uid: "emu-shift-ad", email: "emu-admin@example.test", name: "名古屋 管理者役", admin: true, order: 7 },
  { key: "ts", uid: "emu-shift-ts", email: "emu-test1@example.test", name: "テスト 役", punchType: "office", order: 8 },
];
const R = Object.fromEntries(ROLES.map(r => [r.key, r]));

const DOC = (p) => `projects/${PROJECT}/databases/(default)/documents/${p}`;
async function call(url, method, body) {
  const res = await fetch(url, { method, headers: { Authorization: "Bearer owner", "Content-Type": "application/json; charset=utf-8" }, body: body ? JSON.stringify(body) : undefined });
  const t = await res.text();
  if (!res.ok) throw new Error(`${method} ${url} → ${res.status} ${t.slice(0, 300)}`);
  return t ? JSON.parse(t) : null;
}
function val(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === "string") return { stringValue: v };
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(val) } };
  return { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, val(x)])) } };
}
const writes = [];
const put = (p, data, now = []) => writes.push({ update: { name: DOC(p), fields: val(data).mapValue.fields },
  ...(now.length ? { updateTransforms: now.map(f => ({ fieldPath: f, setToServerValue: "REQUEST_TIME" })) } : {}) });
async function flush() {
  for (let i = 0; i < writes.length; i += 400) {
    await call(`http://${FS}/v1/projects/${PROJECT}/databases/(default)/documents:commit`, "POST", { writes: writes.slice(i, i + 400) });
  }
  writes.length = 0;
}

const JST = 9 * 3600e3;
const ymd = (ms) => new Date(ms + JST).toISOString().slice(0, 10);
const addD = (d, n) => new Date(Date.parse(d + "T00:00:00Z") + n * 86400e3).toISOString().slice(0, 10);
const TODAY = ymd(Date.now());
const THIS_M = TODAY.slice(0, 7);

function shift(who, date, car, start = "09:00", end = "15:00") {
  put(`shifts/${date}_${who.email}`, { branch: B, date, email: who.email, mode: who.punchType, car, start, end, by: who.email }, ["updatedAt"]);
  if (car) put(`shift_slots/${B}_${date}_${car}`, { branch: B, date, car, email: who.email });
}

(async () => {
  try { await fetch(`http://${FS}/`); await fetch(`http://${AUTH}/`); }
  catch { console.error("エミュレータに繋がりません（firebase emulators:start --only auth,firestore --project housemarket-map）"); process.exit(1); }
  await call(`http://${AUTH}/emulator/v1/projects/${PROJECT}/accounts`, "DELETE");
  await call(`http://${FS}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, "DELETE");
  for (const r of ROLES) {
    await call(`http://${AUTH}/identitytoolkit.googleapis.com/v1/projects/${PROJECT}/accounts`, "POST",
      { localId: r.uid, email: r.email, password: PASSWORD, displayName: r.name, emailVerified: true });
    const dn = { name: r.name, branch: r.branch || B, order: r.order };
    if (r.punchType) dn.punchType = r.punchType;
    put(`displayNames/${r.email}`, dn);
    if (r.admin) put(`admins/${r.uid}`, { note: "emulator seed (S-1)" });
  }
  put(`punch_sites/${B}`, { lat: 35.126869, lng: 136.929306, radiusM: 100 });
  const dStop = addD(TODAY, 2), dClosed = addD(TODAY, 3);
  const closedFill = "2027-01-13", stopFill = ["2027-02-10", "2027-02-11"];   // 印刷の確認用（下の FILL）
  put(`shift_config/${B}`, { openFrom: THIS_M + "-01", closedDays: [dClosed, closedFill], cars: {
    "1": { label: "1号車", order: 1, preferred: null, retired: false, retiredAt: "", stops: [], stopDays: [] },
    "3": { label: "3号車", order: 2, preferred: null, retired: false, retiredAt: "", stops: [], stopDays: [] },
    "4": { label: "4号車", order: 3, preferred: null, retired: false, retiredAt: "", stops: [{ from: dStop, to: dStop, memo: "車検" }, { from: stopFill[0], to: stopFill[1], memo: "車検" }], stopDays: [dStop, ...stopFill] },
    "5": { label: "5号車", order: 4, preferred: R.ok.email, retired: false, retiredAt: "", stops: [], stopDays: [] } } });
  // 見本の登録（今月・翌月）
  shift(R.a, addD(TODAY, 1), "1");
  shift(R.ok, addD(TODAY, 1), "5", "08:30", "16:00");
  shift(R.dr, addD(TODAY, 1), null, "10:00", "15:00");
  shift(R.b, addD(TODAY, 4), "3");
  shift(R.ts, addD(TODAY, 4), "1");   // テスト用：表・印刷には出ない（車は埋まっている）
  shift(R.a, TODAY, "1");             // 当日の登録（「店に連絡してください」の確認用）
  // 印刷（A3横1枚）の確認用：4週（2027年2月）・5週（2027年1月）・6週（2027年5月）の月を、毎日 4台＋直行2人で埋める。
  //   名前は本番の名古屋の調査員の最長（空白込み5文字）に合わせる。管理者の代理の扱い（日付の制限なし）。
  //   1/13 は受付しない日（登録なし）、2/10〜2/11 は 4号車が停止（4号車は空ける）
  const FILL = [
    { uid: "emu-fill-1", email: "emu-fill1@example.test", name: "山本 一郎", punchType: "office", order: 11 },
    { uid: "emu-fill-2", email: "emu-fill2@example.test", name: "佐々木 花", punchType: "office", order: 12 },
    { uid: "emu-fill-3", email: "emu-fill3@example.test", name: "中村 健太", punchType: "office", order: 13 },
    { uid: "emu-fill-4", email: "emu-fill4@example.test", name: "小林 真理", punchType: "office", order: 14 },
    { uid: "emu-fill-5", email: "emu-fill5@example.test", name: "高橋 三郎", punchType: "direct", order: 15 },
    { uid: "emu-fill-6", email: "emu-fill6@example.test", name: "伊藤 由美", punchType: "direct", order: 16 },
  ];
  for (const f of FILL) {
    await call(`http://${AUTH}/identitytoolkit.googleapis.com/v1/projects/${PROJECT}/accounts`, "POST",
      { localId: f.uid, email: f.email, password: PASSWORD, displayName: f.name, emailVerified: true });
    put(`displayNames/${f.email}`, { name: f.name, branch: B, order: f.order, punchType: f.punchType });
  }
  const fillShift = (f, d, car, start, end) => {
    put(`shifts/${d}_${f.email}`, { branch: B, date: d, email: f.email, mode: f.punchType, car, start, end, by: R.ad.email }, ["updatedAt"]);
    if (car) put(`shift_slots/${B}_${d}_${car}`, { branch: B, date: d, car, email: f.email });
  };
  for (const [from, to] of [["2027-01-01", "2027-01-31"], ["2027-02-01", "2027-02-28"], ["2027-05-01", "2027-05-31"]]) {
    for (let d = from; d <= to; d = addD(d, 1)) {
      if (d === closedFill) continue;
      fillShift(FILL[0], d, "1", "09:00", "15:00");
      fillShift(FILL[1], d, "3", "10:00", "16:30");
      if (!stopFill.includes(d)) fillShift(FILL[2], d, "4", "08:30", "17:45");
      fillShift(FILL[3], d, "5", "09:15", "15:15");
      fillShift(FILL[4], d, null, "10:00", "15:00");
      fillShift(FILL[5], d, null, "09:00", "17:45");
    }
  }
  await flush();
  console.log("入れました（パスワードはすべて " + PASSWORD + "）");
  for (const r of [...ROLES, ...FILL]) console.log(`  ${r.name.padEnd(10, "　")} ${r.email}${r.admin ? "（管理者）" : ""}`);
})().catch(e => { console.error(e.message); process.exit(1); });

/**
 * U-4（管理者アカウントの無効化／再有効化・オーナーのみ）のエミュレータ検証。
 *
 *   前提：npm run emu:auth（auth,firestore,functions）が起動していること。
 *   実行：
 *     $env:FIREBASE_AUTH_EMULATOR_HOST = "127.0.0.1:9099"
 *     $env:FIRESTORE_EMULATOR_HOST     = "127.0.0.1:8080"
 *     node scripts/verify-u4-admin-disable.mjs
 *
 * 【安全装置】seed-accounts-emu.mjs の emulatorHosts() を import 時に通す（ループバック以外は即終了）。
 * 【破壊的】冒頭で seed() を呼び、エミュレータのデータを全消去して入れ直す。
 *
 * オーナーは uid で判定されるので、エミュレータに「本番のオーナーと同じ uid」のダミーアカウントを作る。
 *   メールはダミー（@housemarket.com・kyoto を含まない＝全店扱い）。uid は秘密情報ではない。
 */
import { emulatorHosts, seed, setFsDoc, DUMMY_PASSWORD, PROJECT } from "./seed-accounts-emu.mjs";

const { authHost: AUTH_HOST, fsHost: FS_HOST } = emulatorHosts();
const REGION = "asia-northeast1";
const AUTH = `http://${AUTH_HOST}`;
const FS_DOCS = `http://${FS_HOST}/v1/projects/${PROJECT}/databases/(default)/documents`;
const FUNCTIONS = `http://127.0.0.1:5001/${PROJECT}/${REGION}`;
const OWNER_HDR = { Authorization: "Bearer owner", "Content-Type": "application/json" };

const OWNER_UID = "ySkruRB47pYcyK9SPhU4OhmIM2r2";   // functions/index.js OWNER_UID / rules isOwner() と同じ
const OWNER  = { uid: OWNER_UID,         email: "emu-dummy-owner@housemarket.com", name: "オーナー(ダミー)" };
const TARGET = { uid: "emu-adm-target",  email: "target-admin@example.test",       name: "退職予定 管理者(ダミー)" };
const NGY_ADMIN = { uid: "emu-ngy-admin", email: "nagoya-admin@example.test" };          // seed の名古屋管理者
const ALLSTORE  = { uid: "emu-allstore",  email: "emu-dummy-allstore@housemarket.com" };  // seed の全店管理者（オーナーではない）
const SURVEYOR  = { uid: "emu-ngy-a",     email: "nagoya-surveyor-a@example.test" };

let pass = 0, fail = 0;
function check(label, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✔ ${label}`); }
  else { fail++; console.log(`  ✖ ${label}${detail ? "  … " + detail : ""}`); }
}

async function createAuth(u) {
  const res = await fetch(`${AUTH}/identitytoolkit.googleapis.com/v1/projects/${PROJECT}/accounts`, {
    method: "POST", headers: OWNER_HDR,
    body: JSON.stringify({ localId: u.uid, email: u.email, password: DUMMY_PASSWORD }),
  });
  if (res.status !== 200) throw new Error(`createAuth ${u.email}: ${res.status} ${await res.text()}`);
}
async function signIn(email) {
  const res = await fetch(`${AUTH}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=emulator`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: DUMMY_PASSWORD, returnSecureToken: true }),
  });
  const j = await res.json();
  return { idToken: j.idToken, error: j.error && j.error.message };
}
async function token(u) {
  const r = await signIn(u.email);
  if (!r.idToken) throw new Error(`サインイン失敗 ${u.email}: ${r.error}`);
  return r.idToken;
}
async function callFn(name, data, idToken) {
  const headers = { "Content-Type": "application/json" };
  if (idToken) headers.Authorization = `Bearer ${idToken}`;
  const res = await fetch(`${FUNCTIONS}/${name}`, { method: "POST", headers, body: JSON.stringify({ data }) });
  const j = await res.json().catch(() => ({}));
  if (j.error) return { ok: false, status: j.error.status, message: j.error.message };
  return { ok: true, result: j.result };
}
async function authUser(uid) {
  const res = await fetch(`${AUTH}/identitytoolkit.googleapis.com/v1/projects/${PROJECT}/accounts:lookup`, {
    method: "POST", headers: OWNER_HDR, body: JSON.stringify({ localId: [uid] }),
  });
  return ((await res.json()).users || [])[0];
}
// path の doc を取得。idToken 無し＝rules バイパス（owner）。戻り値 { status, doc }
async function fsGet(path, idToken) {
  const segs = path.split("/").map(encodeURIComponent).join("/");
  const res = await fetch(`${FS_DOCS}/${segs}`, { headers: { Authorization: `Bearer ${idToken || "owner"}` } });
  return { status: res.status, doc: res.status === 200 ? await res.json() : null };
}
// クライアント（ユーザーの idToken）として直接書き込む＝rules の検証
async function fsWriteAs(path, idToken, fields = { probe: { stringValue: "x" } }) {
  const segs = path.split("/").map(encodeURIComponent).join("/");
  const res = await fetch(`${FS_DOCS}/${segs}`, {
    method: "PATCH", headers: { Authorization: `Bearer ${idToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ fields }),
  });
  return res.status;
}
async function fsDeleteAs(path, idToken) {
  const segs = path.split("/").map(encodeURIComponent).join("/");
  const res = await fetch(`${FS_DOCS}/${segs}`, { method: "DELETE", headers: { Authorization: `Bearer ${idToken}` } });
  return res.status;
}
async function auditLogs() {
  const res = await fetch(`${FS_DOCS}/account_audit_logs?pageSize=300`, { headers: { Authorization: "Bearer owner" } });
  return ((await res.json()).documents || []);
}
const fv = (doc, k) => { const v = doc && doc.fields && doc.fields[k]; return v && (v.stringValue ?? v.booleanValue); };

async function main() {
  console.log(`エミュレータ: auth=${AUTH_HOST} / firestore=${FS_HOST} / functions=${FUNCTIONS}`);
  await seed({ quiet: true });
  for (const u of [OWNER, TARGET]) {
    await createAuth(u);
    await setFsDoc(`displayNames/${u.email}`, { name: u.name, branch: "名古屋" });
  }
  await setFsDoc(`admins/${OWNER.uid}`, { email: OWNER.email });
  await setFsDoc(`admins/${TARGET.uid}`, { email: TARGET.email, note: "中身そのまま退避されるかの確認用" });
  console.log("✔ シード投入（seed ＋ オーナー・対象管理者）\n");

  const tOwner = await token(OWNER);
  const tNgy = await token(NGY_ADMIN);
  const tAll = await token(ALLSTORE);
  const tTargetBefore = await token(TARGET);   // 無効化前に取ったトークン（無効化後も期限内は使える前提で検証）
  const originalAdminDoc = (await fsGet(`admins/${TARGET.uid}`)).doc.fields;

  console.log("■ オーナー以外の管理者は操作できない（Functions）");
  let r = await callFn("setAdminDisabled", { uid: TARGET.uid, disabled: true }, tNgy);
  check("名古屋管理者 → setAdminDisabled は permission-denied", !r.ok && r.status === "PERMISSION_DENIED", JSON.stringify(r));
  r = await callFn("setAdminDisabled", { uid: TARGET.uid, disabled: true }, tAll);
  check("全店扱いの管理者（オーナー以外）→ permission-denied", !r.ok && r.status === "PERMISSION_DENIED", JSON.stringify(r));
  r = await callFn("setAdminDisabled", { uid: TARGET.uid, disabled: true }, await token(SURVEYOR));
  check("調査員 → permission-denied", !r.ok && r.status === "PERMISSION_DENIED", JSON.stringify(r));
  r = await callFn("setAdminDisabled", { uid: TARGET.uid, disabled: true }, null);
  check("未ログイン → unauthenticated", !r.ok && r.status === "UNAUTHENTICATED", JSON.stringify(r));
  r = await callFn("setAccountDisabled", { uid: TARGET.uid, disabled: true }, tNgy);
  check("名古屋管理者 → 既存の setAccountDisabled でも管理者は不可（従来どおり）", !r.ok && r.status === "FAILED_PRECONDITION", JSON.stringify(r));
  check("  → 対象はまだ有効・admins も残っている", !(await authUser(TARGET.uid)).disabled && (await fsGet(`admins/${TARGET.uid}`)).status === 200);

  console.log("\n■ オーナーでも不可なケース");
  r = await callFn("setAdminDisabled", { uid: OWNER.uid, disabled: true }, tOwner);
  check("自分自身 → failed-precondition", !r.ok && r.status === "FAILED_PRECONDITION", JSON.stringify(r));
  check("  → オーナーは有効のまま・admins も残っている", !(await authUser(OWNER.uid)).disabled && (await fsGet(`admins/${OWNER.uid}`)).status === 200);
  r = await callFn("setAdminDisabled", { uid: SURVEYOR.uid, disabled: true }, tOwner);
  check("調査員を setAdminDisabled → failed-precondition（管理者ではない）", !r.ok && r.status === "FAILED_PRECONDITION", JSON.stringify(r));
  check("  → 調査員は有効のまま", !(await authUser(SURVEYOR.uid)).disabled);
  r = await callFn("setAdminDisabled", { uid: TARGET.uid, disabled: false }, tOwner);
  check("無効化していない管理者を再有効化 → failed-precondition", !r.ok && r.status === "FAILED_PRECONDITION", JSON.stringify(r));
  r = await callFn("setAdminDisabled", { uid: "no-such-uid", disabled: true }, tOwner);
  check("存在しない uid → not-found", !r.ok && r.status === "NOT_FOUND", JSON.stringify(r));
  r = await callFn("setAdminDisabled", { uid: TARGET.uid, disabled: "yes" }, tOwner);
  check("disabled が boolean でない → invalid-argument", !r.ok && r.status === "INVALID_ARGUMENT", JSON.stringify(r));

  console.log("\n■ オーナーが管理者を無効化");
  r = await callFn("setAdminDisabled", { uid: TARGET.uid, disabled: true }, tOwner);
  check("ok", r.ok && r.result.disabled === true, JSON.stringify(r));
  check("Auth が disabled", (await authUser(TARGET.uid)).disabled === true);
  check("admins/{uid} が無い", (await fsGet(`admins/${TARGET.uid}`)).status === 404);
  const parked = (await fsGet(`admins_disabled/${TARGET.uid}`)).doc;
  check("admins_disabled/{uid} に中身そのまま退避されている", parked && JSON.stringify(parked.fields) === JSON.stringify(originalAdminDoc),
    JSON.stringify(parked && parked.fields));
  const si = await signIn(TARGET.email);
  check("ログインできない（USER_DISABLED）", !si.idToken && /USER_DISABLED/.test(si.error || ""), si.error);
  r = await callFn("listAccounts", {}, tTargetBefore);
  check("無効化前のトークンでも Functions の管理者操作は permission-denied", !r.ok && r.status === "PERMISSION_DENIED", JSON.stringify(r));
  const st = await fsWriteAs("survey_rounds/u4probe", tTargetBefore, { probe: { stringValue: "x" } });
  check("無効化前のトークンでも rules の isAdmin() 書き込み（survey_rounds）は拒否", st === 403, `status ${st}`);
  const dn = (await fsGet(`displayNames/${TARGET.email}`)).doc;
  check("displayNames は残っている（氏名そのまま）", dn && fv(dn, "name") === TARGET.name);
  r = await callFn("setAdminDisabled", { uid: TARGET.uid, disabled: true }, tOwner);
  check("二重に無効化 → failed-precondition", !r.ok && r.status === "FAILED_PRECONDITION", JSON.stringify(r));

  console.log("\n■ チェック②の穴塞ぎ：無効化中の管理者を他の管理者が触れない");
  r = await callFn("setAccountDisabled", { uid: TARGET.uid, disabled: false }, tNgy);
  check("名古屋管理者 → setAccountDisabled で再有効化 → failed-precondition", !r.ok && r.status === "FAILED_PRECONDITION", JSON.stringify(r));
  r = await callFn("setAccountDisabled", { uid: TARGET.uid, disabled: false }, tAll);
  check("全店管理者（オーナー以外）→ 同じく failed-precondition", !r.ok && r.status === "FAILED_PRECONDITION", JSON.stringify(r));
  r = await callFn("resetSurveyorPassword", { uid: TARGET.uid }, tNgy);
  check("名古屋管理者 → resetSurveyorPassword → failed-precondition", !r.ok && r.status === "FAILED_PRECONDITION", JSON.stringify(r));
  check("  → 対象は無効のまま", (await authUser(TARGET.uid)).disabled === true);

  console.log("\n■ listAccounts（オーナー）");
  r = await callFn("listAccounts", {}, tOwner);
  const row = r.ok ? r.result.find(x => x.uid === TARGET.uid) : null;
  check("対象行：adminDisabled=true / isAdmin=false / disabled=true", row && row.adminDisabled === true && row.isAdmin === false && row.disabled === true, JSON.stringify(row));
  const ownerRow = r.ok ? r.result.find(x => x.uid === OWNER.uid) : null;
  check("オーナー行：isAdmin=true / adminDisabled=false", ownerRow && ownerRow.isAdmin === true && ownerRow.adminDisabled === false, JSON.stringify(ownerRow));

  console.log("\n■ rules：クライアントからの直接操作（コンソールでの書き込み相当）");
  check("名古屋管理者 → admins/{任意} の作成は拒否", (await fsWriteAs("admins/u4-evil", tNgy)) === 403);
  check("名古屋管理者 → admins/{オーナー} の削除は拒否", (await fsDeleteAs(`admins/${OWNER.uid}`, tNgy)) === 403);
  check("名古屋管理者 → admins_disabled の書き込みは拒否", (await fsWriteAs(`admins_disabled/${TARGET.uid}`, tNgy)) === 403);
  check("名古屋管理者 → admins_disabled の読み取りは拒否", (await fsGet(`admins_disabled/${TARGET.uid}`, tNgy)).status === 403);
  check("全店管理者（オーナー以外）→ admins_disabled の読み取りは拒否", (await fsGet(`admins_disabled/${TARGET.uid}`, tAll)).status === 403);
  check("オーナー → admins への書き込みも拒否（write: false）", (await fsWriteAs("admins/u4-evil", tOwner)) === 403);
  check("オーナー → admins_disabled への書き込みも拒否", (await fsWriteAs(`admins_disabled/${TARGET.uid}`, tOwner)) === 403);
  check("オーナー → admins_disabled の読み取りは可", (await fsGet(`admins_disabled/${TARGET.uid}`, tOwner)).status === 200);
  check("  → 直接書き込みで中身は変わっていない", JSON.stringify((await fsGet(`admins_disabled/${TARGET.uid}`)).doc.fields) === JSON.stringify(originalAdminDoc));
  check("  → admins/u4-evil は作られていない", (await fsGet("admins/u4-evil")).status === 404);

  console.log("\n■ オーナーが再有効化");
  r = await callFn("setAdminDisabled", { uid: TARGET.uid, disabled: false }, tOwner);
  check("ok", r.ok && r.result.disabled === false, JSON.stringify(r));
  check("Auth が有効", !(await authUser(TARGET.uid)).disabled);
  const back = (await fsGet(`admins/${TARGET.uid}`)).doc;
  check("admins/{uid} が元の中身で戻っている", back && JSON.stringify(back.fields) === JSON.stringify(originalAdminDoc), JSON.stringify(back && back.fields));
  check("admins_disabled/{uid} は無い", (await fsGet(`admins_disabled/${TARGET.uid}`)).status === 404);
  const si2 = await signIn(TARGET.email);
  check("ログインできる", !!si2.idToken, si2.error);
  r = await callFn("listAccounts", {}, si2.idToken);
  check("再ログイン後は管理者として listAccounts が通る", r.ok, JSON.stringify(r));

  console.log("\n■ 監査ログ");
  const logs = (await auditLogs()).filter(x => fv(x, "targetUid") === TARGET.uid);
  const actions = logs.map(x => fv(x, "action")).sort();
  check("admin_disable 1件・admin_enable 1件だけ（失敗した操作は残らない）",
    JSON.stringify(actions) === JSON.stringify(["admin_disable", "admin_enable"]), JSON.stringify(actions));
  check("実行者はオーナー", logs.every(x => fv(x, "byUid") === OWNER_UID));

  console.log(`\n結果: ${pass} 合格 / ${fail} 不合格`);
  process.exit(fail ? 1 : 0);
}

main().catch(e => { console.error("✖", e.stack || e.message); process.exit(1); });

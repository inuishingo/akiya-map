const { createHash, createHmac, sign, timingSafeEqual } = require("node:crypto");

const chatLink = "\n\nhttps://chat.line.biz/account/@276cygpi";
const bodyHeading = "\n\n■ メッセージ本文\n";
let lineAccessToken;
let lineTokenValidUntil = 0;

function formatNotifications(message, senderName) {
  const arrival = senderName
    ? senderName + "さんから新着メッセージが届きました。"
    : "LINEに新着メッセージが届きました。";
  const heading = "【HM名古屋 空家調査員】\n" + arrival;
  const bodyLimit = 2000 - heading.length - bodyHeading.length - chatLink.length;
  if (message?.type !== "text" || typeof message.text !== "string" || !message.text.length) {
    return [heading + chatLink];
  }

  const notifications = [];
  let part = "";
  for (const character of message.text) {
    if (part.length + character.length > bodyLimit) {
      notifications.push(heading + bodyHeading + part + chatLink);
      part = "";
    }
    part += character;
  }
  notifications.push(heading + bodyHeading + part + chatLink);
  return notifications;
}

async function getLineSenderName(userId, channelSecret) {
  if (typeof userId !== "string" || !/^U[0-9a-f]{32}$/i.test(userId)) return "";
  const signal = AbortSignal.timeout(4500);
  try {
    if (Date.now() >= lineTokenValidUntil) {
      const tokenResponse = await fetch("https://api.line.me/oauth2/v3/token", {
        method: "POST",
        signal,
        body: new URLSearchParams({
          grant_type: "client_credentials",
          client_id: "2012732884",
          client_secret: channelSecret,
        }),
      });
      if (!tokenResponse.ok) throw new Error("LINE_TOKEN");
      const { access_token, expires_in } = await tokenResponse.json();
      if (typeof access_token !== "string" || !access_token) throw new Error("LINE_TOKEN");
      lineAccessToken = access_token;
      lineTokenValidUntil = Date.now() + (Number.isFinite(expires_in) ? Math.max(0, expires_in - 60) * 1000 : 0);
    }

    const response = await fetch("https://api.line.me/v2/bot/profile/" + userId, {
      headers: { Authorization: "Bearer " + lineAccessToken },
      signal,
    });
    if (response.status === 404) return "";
    if (!response.ok) throw new Error("LINE_PROFILE");
    const { displayName } = await response.json();
    if (typeof displayName !== "string") return "";
    return Array.from(displayName.replace(/\s+/gu, " ").trim()).slice(0, 100).join("");
  } catch {
    console.warn("LINE_CHAT_DM_SENDER_NAME_UNAVAILABLE");
    return "";
  }
}

async function openWorksChannel(config) {
  const now = Math.floor(Date.now() / 1000);
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const unsigned = encode({ alg: "RS256", typ: "JWT" }) + "." +
    encode({ iss: config.clientId, sub: config.serviceAccount, iat: now, exp: now + 300 });
  const signature = sign("RSA-SHA256", Buffer.from(unsigned), config.privateKey.replace(/\\n/g, "\n"));
  const response = await fetch("https://auth.worksmobile.com/oauth2/v2.0/token", {
    method: "POST",
    signal: AbortSignal.timeout(8000),
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      client_id: config.clientId,
      client_secret: config.clientSecret,
      assertion: unsigned + "." + signature.toString("base64url"),
      scope: "bot",
    }),
  });
  if (!response.ok) throw new Error("WORKS_TOKEN");
  const { access_token: token } = await response.json();
  if (!token) throw new Error("WORKS_TOKEN");
  const url = "https://www.worksapis.com/v1.0/bots/12114404/channels/" + encodeURIComponent(config.channelId);
  const headers = { Authorization: "Bearer " + token };
  const channel = await fetch(url, { headers, signal: AbortSignal.timeout(8000) });
  if (!channel.ok || (await channel.json()).title !== "空家調査員") throw new Error("WORKS_DESTINATION");
  return (message) => fetch(url + "/messages", {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    signal: AbortSignal.timeout(8000),
    body: JSON.stringify({ content: { type: "text", text: message } }),
  });
}

function createLineChatDmHandler({ getLineSecret, getWorksConfig, store, connect = openWorksChannel }) {
  return async (req, res) => {
    if (req.method !== "POST") return res.sendStatus(405);
    const signature = req.get("x-line-signature");
    if (!Buffer.isBuffer(req.rawBody) || !/^[A-Za-z0-9+/]{43}=$/.test(signature || "")) {
      return res.sendStatus(401);
    }
    const lineSecret = getLineSecret();
    const expected = createHmac("sha256", lineSecret).update(req.rawBody).digest();
    if (!timingSafeEqual(expected, Buffer.from(signature, "base64"))) return res.sendStatus(401);

    const events = req.body?.events;
    if (!Array.isArray(events)) return res.sendStatus(400);
    const messages = events.filter((event) =>
      event?.type === "message" && event.mode === "active" &&
      event.source?.type === "user" && /^[A-Za-z0-9_-]{1,100}$/.test(event.webhookEventId || ""));
    if (!messages.length) return res.sendStatus(200);

    try {
      const send = await connect(getWorksConfig());
      for (const event of messages) {
        const key = createHash("sha256").update(event.webhookEventId).digest("hex");
        const entry = store.doc(key);
        const claimed = await store.firestore.runTransaction(async (transaction) => {
          if ((await transaction.get(entry)).exists) return false;
          transaction.create(entry, { status: "sending", at: new Date() });
          return true;
        });
        if (!claimed) continue;

        let status = "uncertain";
        try {
          const senderName = await getLineSenderName(event.source.userId, lineSecret);
          for (const notification of formatNotifications(event.message, senderName)) {
            status = "uncertain";
            const result = await send(notification);
            if (!result.ok) {
              if (result.status < 500) status = "rejected";
              break;
            }
            status = "sent";
          }
        } finally {
          await entry.update({ status });
          if (status !== "sent") console.error("LINE_CHAT_DM_DELIVERY_" + status.toUpperCase());
        }
      }
      return res.sendStatus(200);
    } catch {
      console.error("LINE_CHAT_DM_PROCESSING_FAILED");
      return res.sendStatus(503);
    }
  };
}

module.exports = { createLineChatDmHandler };

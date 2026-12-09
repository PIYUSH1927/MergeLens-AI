const nodemailer = require("nodemailer");

// Generate MIME locally. Stream transport never connects to an SMTP server.
const encoder = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: "windows" });

async function googleRequest(url, headers, body) {
  const response = await fetch(url, {
    method: "POST",
    headers,
    body,
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error("Gmail API request failed");
    error.code = `GMAIL_API_${response.status}`;
    throw error;
  }
  return data;
}

async function sendGmailVerification({ from, to, subject, text, clientId, clientSecret, refreshToken }) {
  const mime = await encoder.sendMail({
    from: { name: "MergeLens AI", address: from },
    to, subject, text,
  });
  const { access_token: accessToken } = await googleRequest(
    "https://oauth2.googleapis.com/token",
    { "Content-Type": "application/x-www-form-urlencoded" },
    new URLSearchParams({
      client_id: clientId, client_secret: clientSecret,
      refresh_token: refreshToken, grant_type: "refresh_token",
    }),
  );
  if (!accessToken) throw new Error("Google did not issue an access token");
  const { id } = await googleRequest(
    "https://gmail.googleapis.com/gmail/v1/users/me/messages/send",
    { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    JSON.stringify({ raw: mime.message.toString("base64url") }),
  );
  if (!id) throw new Error("Gmail did not accept the message");
}

module.exports = { sendGmailVerification };

const defaultOrigin = "https://www.docufyai.in";

function frontendOrigin(value = process.env.FRONTEND_URL) {
  if (!value) return defaultOrigin;
  const target = new URL(value);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(target.hostname);
  if ((target.protocol !== "https:" && !(target.protocol === "http:" && loopback)) ||
      target.username || target.password || target.pathname !== "/" || target.search || target.hash) {
    throw new Error("FRONTEND_URL must be an HTTPS origin or a localhost development origin");
  }
  return target.origin;
}

module.exports = { frontendOrigin };

class AppError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const NETWORK_MESSAGES = {
  ECONNREFUSED: "Connection refused. Check the host and port.",
  ENOTFOUND: "Host not found. Check the server address.",
  EAI_AGAIN: "Host name lookup failed. Check your network or the server address.",
  ETIMEDOUT: "Connection timed out.",
  ECONNRESET: "The server reset the connection.",
  EHOSTUNREACH: "Host unreachable.",
  ENETUNREACH: "Network unreachable.",
};

const TLS_CODES = /CERT|SELF_SIGNED|ERR_TLS|UNABLE_TO_VERIFY/;

// Turns library/network errors into { status, message, code } for the client.
function describe(err) {
  if (err instanceof AppError) return { status: err.status, message: err.message, code: err.code };
  const raw = String((err && err.message) || err || "Unknown error");
  const code = err && err.code;
  if (code === 530 || /authentication methods failed/i.test(raw)) {
    return { status: 502, message: "Login failed. Check the username and password." };
  }
  if (code === 550) return { status: 502, message: "Not found or permission denied (" + raw + ")" };
  if (typeof code === "string" && TLS_CODES.test(code)) {
    return {
      status: 502,
      message: "TLS certificate could not be verified (" + raw + "). Enable “Allow untrusted certificate” only if you trust this server.",
    };
  }
  for (const key of Object.keys(NETWORK_MESSAGES)) {
    if (code === key || raw.includes(key)) return { status: 502, message: NETWORK_MESSAGES[key] };
  }
  return { status: 502, message: raw };
}

const cancelled = () => new AppError(499, "Cancelled", "CANCELLED");

module.exports = { AppError, describe, cancelled };

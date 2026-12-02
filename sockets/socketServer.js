const { Server } = require("socket.io");
const { verifyAccessToken } = require("../utils/token");
const { activeLoginSessions } = require("../sockets/activeLoginSessions");

let io = null;

function getAllowedOrigins() {
  if (!process.env.CORS_ORIGINS) {
    return ["http://localhost:5173"];
  }
  return process.env.CORS_ORIGINS.split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
}

function initSocket(httpServer, allowedOrigins = getAllowedOrigins()) {
  io = new Server(httpServer, {
    cors: {
      origin: allowedOrigins,
      credentials: true,
    },
  });

  io.use((socket, next) => {
    const auth = socket.handshake.auth;

    if (auth?.kiosk_key) {
      if (auth.kiosk_key === process.env.KIOSK_SECRET_KEY) {
        socket.isKiosk = true;
        return next();
      }
      return next(new Error("Invalid Kiosk Key"));
    }

    if (auth?.rfidSessionToken) {
      socket.isLoginTerminal = true;
      return next();
    }

    const token = auth?.token;
    if (!token) return next(new Error("Authentication required."));
    try {
      const payload = verifyAccessToken(token);
      socket.user = payload;
      return next();
    } catch (err) {
      return next(
        new Error(
          err.name === "TokenExpiredError" ? "TOKEN_EXPIRED" : "TOKEN_INVALID",
        ),
      );
    }
  });

  io.on("connection", (socket) => {
    socket.on("auth:join_login_room", (token, ack) => {
      for (const room of [...socket.rooms]) {
        if (room.startsWith("rfid-session:")) socket.leave(room);
      }

      let matchedDeviceId = null;
      for (const [deviceId, activeToken] of activeLoginSessions.entries()) {
        if (activeToken === token) {
          matchedDeviceId = deviceId;
          break;
        }
      }

      if (matchedDeviceId) {
        socket.join(`rfid-session:${token}`);
        socket.join("kiosk-room");
        console.log(
          `[Socket] Terminal ${matchedDeviceId} joined/renewed login room with token ${token.slice(0, 8)}…`,
        );
        if (typeof ack === "function") ack({ success: true });
      } else {
        console.log(`[Socket] Invalid or expired RFID session token`);
        if (typeof ack === "function")
          ack({ success: false, reason: "expired" });
      }
    });

    if (socket.isKiosk) {
      socket.join("kiosk-room");
      console.log("✅ Kiosk Socket Connected and joined kiosk-room!");
    } else if (socket.user) {
      // User room
      socket.join(`user:${socket.user.userId}`);

      // Mobile session room
      if (socket.user.sid) {
        socket.join(`session:${socket.user.sid}`);
      }

      // Mobile session and Web session
      const isMobileSession = !!socket.user.sid;

      // Web users only
      if (
        !isMobileSession &&
        ["STAFF", "LIBRARIAN", "ADMIN"].includes(socket.user.role)
      ) {
        socket.join(`role:${socket.user.role}`);
        socket.join("inout-monitor");
      }
    }

    socket.on("disconnect", () => {});
  });

  return io;
}

function getIO() {
  if (!io) throw new Error("Socket.io not initialized.");
  return io;
}

module.exports = { initSocket, getIO };

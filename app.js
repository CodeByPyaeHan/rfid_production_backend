const cookieParser = require("cookie-parser");
require("dotenv").config();
const express = require("express");
const cors = require("cors");
const path = require("path");
const mongoose = require("mongoose");
const http = require("http");
const rateLimit = require("express-rate-limit");

const catalogRoutes = require("./routes/catalog_route");
const shelfRoutes = require("./routes/shelf_route");
const userRoute = require("./routes/user_route");
const departmentRoute = require("./routes/department_route");
const semesterRoute = require("./routes/semester_route");
const userInOutLogRoute = require("./routes/userInOutLog_router");
const deviceRoute = require("./routes/device_route");
const scanLogRoute = require("./routes/scanLog_route");
const authRoute = require("./routes/auth_route");
const budgetRoute = require("./routes/budget_route");
const financeRoute = require("./routes/finance_route");
const borrowRuleRoute = require("./routes/borrowRule_route");
const fineRuleRoute = require("./routes/fineRule_route");
const circulationRoute = require("./routes/circulation_route");
const appRoutes = require("./routes/app_routes");

const { startReservationExpiryJob } = require("./jobs/reservationExpiry_job");
const { startDueSoonReminderJob } = require("./jobs/dueSoonReminder_job");
const { startOverdueReminderJob } = require("./jobs/overdueReminder_job");
const { initSocket } = require("./sockets/socketServer");
const mqttService = require("./services/mqtt_service");
const { formatDuplicateKeyMessage } = require("./utils/duplicateKeyError");
const { mobileVersionGuard } = require("./middleware/mobile_version_guard");

const allowedOrigins = process.env.CORS_ORIGINS
  ? process.env.CORS_ORIGINS.split(",")
      .map((origin) => origin.trim())
      .filter(Boolean)
  : ["http://localhost:5173"];

const app = express();

app.set("trust proxy", 2);

app.use(cookieParser());

app.use(
  cors({
    origin: allowedOrigins,
    methods: ["GET", "POST", "PUT", "DELETE", "PATCH"],
    credentials: true,
    allowedHeaders: ["Content-Type", "Authorization", "x-kiosk-key"],
  }),
);
app.use(express.json());

const generalApiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 1500,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) =>
    Boolean(req.headers["x-kiosk-key"]) ||
    req.path.startsWith("/rfid") ||
    req.path.startsWith("/device") ||
    req.path.startsWith("/scanlogs") ||
    req.path.startsWith("/inoutlogs"),
  handler: (req, res, next, options) => {
    console.warn(
      `[RATE LIMIT] ip=${req.ip} xff=${req.headers["x-forwarded-for"]} url=${req.originalUrl}`,
    );
    res.status(options.statusCode).json(options.message);
  },
  message: {
    success: false,
    message: "Too many requests, please try again later.",
  },
});

app.use("/api", generalApiLimiter);

app.use("/api/app", appRoutes);
app.use("/api", mobileVersionGuard);

app.use("/api/auth/", authRoute);
app.use("/api/catalog", catalogRoutes);
app.use("/api/catalog", require("./routes/catalogExchange_route"));
app.use("/api/shelves", shelfRoutes);
app.use("/api/users", userRoute);
app.use("/api/dept", departmentRoute);
app.use("/api/sem", semesterRoute);
app.use("/api/inoutlogs", userInOutLogRoute);
app.use("/api/device/", deviceRoute);
app.use("/api/scanlogs/", scanLogRoute);
app.use("/api/bookmarks", require("./routes/bookmark_route"));

app.use("/api/budgets", budgetRoute);
app.use("/api/finance/", financeRoute);

app.use("/api/borrow-rules", borrowRuleRoute);
app.use("/api/fine-rules", fineRuleRoute);

app.use("/api/circulation", circulationRoute);
app.use("/api/fines", require("./routes/fine_route"));
app.use("/api/fine-transactions", require("./routes/fineTransaction_route"));

app.use("/api/reservations", require("./routes/reservation_route"));
app.use("/api/notifications", require("./routes/notification_route"));
app.use(
  "/api/notification-templates",
  require("./routes/notificationTemplate_route"),
);

app.use("/api/audit-logs", require("./routes/auditLog_route"));
app.use("/api/dashboard", require("./routes/dashboard_route"));
app.use("/api/admin/dashboard", require("./routes/adminDashboard_route"));
app.use(
  "/uploads",
  (req, res, next) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    next();
  },
  express.static(path.join(__dirname, "uploads")),
);
app.use("/api/catalog/books", require("./routes/bookCover_route"));
app.use("/api/library-rules", require("./routes/libraryRule_route"));
app.use("/api/rfid", require("./routes/rfid_routes"));
app.use("/api/settings", require("./routes/systemSetting_route"));
app.use("/api/majors", require("./routes/major_route"));
app.use("/api/reports", require("./routes/reports_route"));
app.use("/api/reviews", require("./routes/review_route"));
app.use("/api/institutions", require("./routes/institution_route"));
app.use("/api/external", require("./routes/external_route"));
app.use("/api/federated-search", require("./routes/federatedSearch_route"));
app.use("/api/receipts", require("./routes/receipt_route"));
app.use("/api/push-devices", require("./routes/push_device_routes"));
app.use("/api/welcome", require("./routes/welcome_bridge_routes"));

app.use((err, req, res, next) => {
  if (err.code === 11000) {
    console.error(err);
    return res.status(409).json({
      success: false,
      message: formatDuplicateKeyMessage(err),
    });
  }

  const status = err.status || 500;

  console.error(err);
  res.status(status).json({
    success: false,
    message: err.message || "Something went wrong",
    ...(err.appCode && { code: err.appCode }),
  });
});

const server = http.createServer(app);
initSocket(server);
const PORT = process.env.PORT || 5000;

mongoose
  .connect(process.env.MONGO_URI)
  .then(() => {
    console.log("Connected to MongoDB");

    startReservationExpiryJob();
    startDueSoonReminderJob();
    startOverdueReminderJob();

    mqttService.init();

    server.listen(PORT, () => {
      console.log(`Server + Socket.io running on port ${PORT}`);
    });
  })
  .catch((err) => {
    console.error("Failed to connect to MongoDB:", err);
  });

module.exports = app;

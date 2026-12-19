const { getIO } = require("../sockets/socketServer");
const Notification = require("../models/notification_model");
const NotificationTemplate = require("../models/notificationTemplate_model");
const User = require("../models/user_model");
const { sendSms } = require("../utils/smspoh");
const pushService = require("./push_service");

const DEFAULT_SMS_TYPES = new Set(["RESERVATION_READY", "DUE_SOON"]);

function httpError(msg, status) {
  const e = new Error(msg);
  e.status = status;
  return e;
}

function render(str, vars) {
  return str.replace(/\{\{(\w+)\}\}/g, (_, key) =>
    vars[key] !== undefined ? vars[key] : "",
  );
}

const DEFAULTS = {
  RESERVATION_READY: {
    title: "စာအုပ်ထုတ်ယူရန် အသင့်ဖြစ်ပါပြီ - {{book_title}}",
    body: "မင်္ဂလာပါ {{student_name}}၊\nသင် ကြိုတင်စာရင်းသွင်းထားသော '{{book_title}}' စာအုပ်ကို စာကြည့်တိုက်ကောင်တာတွင် ထုတ်ယူနိုင်ပြီဖြစ်ပါသည်။\n\n{{hold_expires_at}} မတိုင်မီ လာရောက်ထုတ်ယူပေးပါရန် အသိပေးအပ်ပါသည်။",
  },
  RESERVATION_EXPIRED: {
    title: "Reservation Expired: {{book_title}}",
    body: "Hi {{student_name}}, your reservation for '{{book_title}}' has expired because it was not collected in time.",
  },
  RESERVATION_CANCELLED: {
    title: "Reservation Cancelled: {{book_title}}",
    body: "Hi {{student_name}}, your reservation for '{{book_title}}' has been cancelled.",
  },
  DUE_SOON: {
    title: "စာအုပ်ပြန်အပ်ရန် သတိပေးချက် - {{book_title}}",
    body: "မင်္ဂလာပါ {{student_name}}၊\nသင် ငှားရမ်းထားသော '{{book_title}}' စာအုပ်သည် {{due_date}} တွင် ပြန်အပ်ရမည့်ရက် ပြည့်တော့မည်ဖြစ်ပါသည်။\n\nရက်လွန်ဒဏ်ကြေး မကျသင့်စေရန် သတ်မှတ်ရက်အမီ ပြန်လည်အပ်နှံရန် (သို့မဟုတ်) သက်တမ်းတိုးရန် အသိပေးအပ်ပါသည်။",
  },
  OVERDUE: {
    title: "OVERDUE: {{book_title}}",
    body: "Dear {{student_name}}, your book '{{book_title}}' is {{days_overdue}} days overdue. Daily fine rate: {{fine_amount}} MMK.",
  },
  FINE_ISSUED: {
    title: "New Fine Issued: {{amount}} MMK",
    body: "A fine of {{amount}} MMK has been added to your account for '{{reason}}'. Please settle your dues at the main counter.",
  },
  GENERAL: {
    title: "{{title}}",
    body: "{{message}}",
  },
};

const send = async (
  userId,
  type,
  opts = {},
  session = null,
  registerAfterCommit = null,
) => {
  let userQuery = User.findById(userId).select("role phone name");
  if (session) userQuery = userQuery.session(session);
  const targetUser = await userQuery;
  if (!targetUser || targetUser.role === "GUEST") return null;

  const {
    reference_type = "NONE",
    reference_id = null,
    vars = {},
    smsMessage = null,
  } = opts;

  const mergedVars = {
    student_name: targetUser.name || "",
    ...vars,
  };

  const template = await NotificationTemplate.findOne({ type });

  // Admin က Template ကို Inactive ပိတ်ထားရင် Notification ရော SMS ပါ မပို့ပါ
  if (template && template.is_active === false) {
    return null;
  }

  const shouldSendSms =
    template && typeof template.send_sms === "boolean"
      ? template.send_sms
      : DEFAULT_SMS_TYPES.has(type);

  const fallback = DEFAULTS[type];
  const titleSrc = template?.title_template || fallback?.title || type;
  const bodySrc = template?.body_template || fallback?.body || "";

  const doc = new Notification({
    user_id: userId,
    type,
    reference_type,
    reference_id,
    title: render(titleSrc, mergedVars),
    message: render(bodySrc, mergedVars),
  });
  if (session) await doc.save({ session });
  else await doc.save();

  const afterCommitFn = () => {
    try {
      getIO().to(`user:${userId}`).emit("notification:new", doc.toObject());
    } catch (err) {
      console.error("Socket emit failed:", err.message);
    }

    if (shouldSendSms && targetUser.phone) {
      const text = smsMessage || `${doc.message}`;
      sendSms(targetUser.phone, text, type.toLowerCase()).catch((err) => {
        console.error(`SMS send failed (${type}):`, err.message);
      });
    }

    pushService.sendToUser(userId, doc.toObject()).catch((err) => {
      console.error("Push failed:", err.message);
    });
  };

  if (registerAfterCommit) registerAfterCommit(afterCommitFn);
  else afterCommitFn();

  return doc;
};

const getAll = async (userId, query = {}) => {
  const { page = 1, unread_only } = query;
  const limit = Number(process.env.PAGE_LIMIT) || 20;
  const currentPage = Number(page);
  const skip = (currentPage - 1) * limit;

  const filter = { user_id: userId };
  if (unread_only === "true") filter.is_read = false;

  const [notifications, total, unreadCount] = await Promise.all([
    Notification.find(filter).sort({ created_at: -1 }).skip(skip).limit(limit),
    Notification.countDocuments(filter),
    Notification.countDocuments({ user_id: userId, is_read: false }),
  ]);
  return {
    notifications,
    unread_count: unreadCount,
    pagination: {
      total,
      totalPages: Math.ceil(total / limit),
      currentPage,
      limit,
    },
  };
};

const markRead = async (id, userId) => {
  const notif = await Notification.findOne({ _id: id, user_id: userId });
  if (!notif) throw httpError("Notification not found.", 404);
  notif.is_read = true;
  notif.read_at = new Date();
  await notif.save();
  return notif;
};

const markAllRead = async (userId) => {
  await Notification.updateMany(
    { user_id: userId, is_read: false },
    { is_read: true, read_at: new Date() },
  );
  return { success: true };
};

const remove = async (id, userId) => {
  const notif = await Notification.findOneAndDelete({
    _id: id,
    user_id: userId,
  });
  if (!notif) throw httpError("Notification not found.", 404);
  return { success: true };
};

module.exports = { send, getAll, markRead, markAllRead, remove };

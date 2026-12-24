const { bookSchema } = require("./schema");
const jwt = require("jsonwebtoken");
const UserService = require("../services/user_service");

module.exports = {
  validateBody: (Schema) => {
    return (req, res, next) => {
      const ret = Schema.validate(req.body);
      if (ret.error) {
        console.error("the error is ", ret.error);
        next(new Error(ret.error.details[0].message));
      } else {
        next();
      }
    };
  },

  validateRow: (row, rowNumber) => {
    const { error, value } = bookSchema.importExcel.validate(row, {
      abortEarly: false,
      stripUnknown: true,
    });

    if (error) {
      return {
        isValid: false,
        errors: error.details.map((d) => `Row ${rowNumber}: ${d.message}`),
      };
    }

    return {
      isValid: true,
      value,
    };
  },

  validateToken: async (req, res, next) => {
    const authHeader = req.headers.authorization;

    if (!authHeader?.startsWith("Bearer ")) {
      const err = new Error("Access token missing.");
      err.status = 401;
      err.appCode = "TOKEN_MISSING";
      return next(err);
    }

    const token = authHeader.split(" ")[1];

    try {
      const decoded = jwt.verify(token, process.env.JWT_ACCESS_SECRET);
      const userId = decoded.userId;

      const user = await UserService.getById(userId);
      if (!user) {
        const err = new Error("User not found.");
        err.status = 401;
        err.appCode = "USER_NOT_FOUND";
        return next(err);
      }
      if (user.is_deleted) {
        const err = new Error("This account has been deleted.");
        err.status = 401;
        err.appCode = "ACCOUNT_DELETED";
        return next(err);
      }

      req.userId = userId;
      req.user = user;

      next();
    } catch (err) {
      if (
        err.name !== "TokenExpiredError" &&
        err.name !== "JsonWebTokenError"
      ) {
        return next(err);
      }

      const isExpired = err.name === "TokenExpiredError";
      const e = new Error(
        isExpired ? "Access token expired." : "Invalid access token.",
      );
      e.status = 401;
      e.appCode = isExpired ? "TOKEN_EXPIRED" : "INVALID_TOKEN";

      next(e);
    }
  },

  optionalToken: async (req, res, next) => {
    const authHeader = req.headers.authorization;

    if (!authHeader?.startsWith("Bearer ")) {
      req.userId = null;
      req.user = null;
      return next();
    }

    const token = authHeader.split(" ")[1];

    try {
      const decoded = jwt.verify(token, process.env.JWT_ACCESS_SECRET);
      const userId = decoded.userId;

      const user = await UserService.getById(userId);
      if (!user || user.is_deleted) {
        req.userId = null;
        req.user = null;
        return next();
      }

      req.userId = userId;
      req.user = user;
      return next();
    } catch {
      req.userId = null;
      req.user = null;
      return next();
    }
  },

  validateManager: () => {
    return (req, res, next) => {
      const role = req.user?.role?.toUpperCase();
      if (role === "ADMIN" || role === "LIBRARIAN") {
        next();
      } else {
        const err = new Error("You have no permission to use this route");
        err.status = 403;
        next(err);
      }
    };
  },

  validateRole: (...roles) => {
    return (req, res, next) => {
      const userRole = req.user?.role?.toUpperCase();
      const allowedRoles = roles.map((r) => r.toUpperCase());

      if (req.user && allowedRoles.includes(userRole)) {
        next();
      } else {
        const err = new Error("You have no permission to use this route");
        err.status = 403;
        next(err);
      }
    };
  },
};

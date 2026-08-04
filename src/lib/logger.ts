import { appendFileSync, existsSync, mkdirSync } from "fs";
import path from "path";

type LogLevel = "debug" | "info" | "warn" | "error";

type LogMeta = Record<string, unknown>;

const LEVEL_ORDER: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const minLevel: LogLevel =
  (process.env.LOG_LEVEL as LogLevel | undefined) ??
  (process.env.NODE_ENV === "production" ? "info" : "debug");

/** Directory for log files (relative to cwd or absolute). Default: logs/ */
const logDir = path.resolve(
  process.cwd(),
  process.env.LOG_DIR?.trim() || "logs"
);

/** Primary log file name. Default: app.log */
const logFileName = process.env.LOG_FILE?.trim() || "app.log";
const logFilePath = path.join(logDir, logFileName);

/** Also mirror to console unless LOG_TO_CONSOLE=false */
const mirrorConsole = process.env.LOG_TO_CONSOLE !== "false";

let dirReady = false;

function ensureLogDir() {
  if (dirReady) return;
  if (!existsSync(logDir)) {
    mkdirSync(logDir, { recursive: true });
  }
  dirReady = true;
}

function shouldLog(level: LogLevel) {
  return LEVEL_ORDER[level] >= LEVEL_ORDER[minLevel];
}

function serializeError(err: unknown): LogMeta {
  if (err instanceof Error) {
    return {
      errName: err.name,
      errMessage: err.message,
      ...(err.stack ? { errStack: err.stack } : {}),
    };
  }
  if (typeof err === "string") return { errMessage: err };
  return { errMessage: String(err) };
}

function writeToFile(line: string) {
  try {
    ensureLogDir();
    appendFileSync(logFilePath, line + "\n", "utf8");
  } catch (err) {
    // Last-resort: never throw from the logger
    console.error(
      JSON.stringify({
        ts: new Date().toISOString(),
        level: "error",
        scope: "logger",
        message: "failed to write log file",
        logFilePath,
        errMessage: err instanceof Error ? err.message : String(err),
      })
    );
  }
}

function write(level: LogLevel, scope: string, message: string, meta?: LogMeta) {
  if (!shouldLog(level)) return;

  const entry = {
    ts: new Date().toISOString(),
    level,
    scope,
    message,
    ...meta,
  };

  const line = JSON.stringify(entry);
  writeToFile(line);

  if (mirrorConsole) {
    if (level === "error") {
      console.error(line);
    } else if (level === "warn") {
      console.warn(line);
    } else {
      console.log(line);
    }
  }
}

export type Logger = {
  debug: (message: string, meta?: LogMeta) => void;
  info: (message: string, meta?: LogMeta) => void;
  warn: (message: string, meta?: LogMeta) => void;
  error: (message: string, meta?: LogMeta | unknown) => void;
  child: (extraScope: string) => Logger;
};

/** Absolute path of the active log file (for diagnostics). */
export function getLogFilePath() {
  return logFilePath;
}

/**
 * Structured JSON logger → `logs/app.log` (JSON lines) + console by default.
 * Env: LOG_LEVEL, LOG_DIR, LOG_FILE, LOG_TO_CONSOLE=false
 */
export function createLogger(scope: string): Logger {
  return {
    debug(message, meta) {
      write("debug", scope, message, meta);
    },
    info(message, meta) {
      write("info", scope, message, meta);
    },
    warn(message, meta) {
      write("warn", scope, message, meta);
    },
    error(message, meta) {
      if (
        meta != null &&
        (meta instanceof Error || typeof meta !== "object" || Array.isArray(meta))
      ) {
        write("error", scope, message, serializeError(meta));
        return;
      }
      write("error", scope, message, meta as LogMeta | undefined);
    },
    child(extraScope) {
      return createLogger(`${scope}:${extraScope}`);
    },
  };
}

export const logger = createLogger("lms");

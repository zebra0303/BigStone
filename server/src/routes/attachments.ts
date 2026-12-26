import { Router, Request, Response, NextFunction } from "express";
import multer from "multer";
import path from "path";
import fs from "fs";
import { v7 as uuidv7 } from "uuid";
import { BadRequestError } from "@zebra/core/server";
import db from "../db/database";
import { requireAdmin } from "../middleware/auth";

const router = Router();

// Require admin auth across all attachment endpoints including downloads
router.use(requireAdmin);

const uploadDir =
  process.env.UPLOAD_DIR || path.resolve(__dirname, "../../data/uploads");
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

const SAFE_EXT_REGEX = /^\.[a-zA-Z0-9]{1,10}$/;
const MAX_ATTACHMENTS_PER_GROUP = 20;
const MAX_ORIGINAL_NAME_LENGTH = 255;

// Block active web/script and executable extensions from being stored or served
const BLOCKED_EXTENSIONS = new Set([
  ".html",
  ".htm",
  ".svg",
  ".js",
  ".mjs",
  ".cjs",
  ".exe",
  ".sh",
  ".bat",
  ".cmd",
  ".com",
  ".pif",
  ".vbs",
  ".ps1",
]);

function resolveSafeUploadPath(filename: string): string | null {
  const safeName = path.basename(filename);
  const resolved = path.resolve(uploadDir, safeName);
  if (!resolved.startsWith(uploadDir + path.sep)) {
    return null;
  }
  return resolved;
}

/** Decode Latin-1 multipart filename to UTF-8, strip control characters & path separators, and cap length. */
export function sanitizeOriginalName(rawLatin1Name: string): string {
  const decoded = Buffer.from(rawLatin1Name, "latin1").toString("utf8");
  const withoutControlChars = Array.from(decoded)
    .filter((ch) => {
      const code = ch.charCodeAt(0);
      return code >= 0x20 && code !== 0x7f;
    })
    .join("");
  const cleaned = withoutControlChars.replace(/[/\\]/g, "_").trim();
  return (cleaned || "attachment").slice(0, MAX_ORIGINAL_NAME_LENGTH);
}

/** Verify group existence and attachment quota BEFORE multer writes the uploaded file to disk. */
function validateGroupBeforeUpload(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  const { groupId } = req.params;
  try {
    const groupExists = db
      .prepare("SELECT id FROM todo_groups WHERE id = ?")
      .get(groupId);
    if (!groupExists) {
      return res.status(404).json({ error: "Todo group not found" });
    }

    const countRow = db
      .prepare(
        "SELECT COUNT(*) as count FROM todo_attachments WHERE groupId = ?",
      )
      .get(groupId) as { count: number } | undefined;
    if ((countRow?.count ?? 0) >= MAX_ATTACHMENTS_PER_GROUP) {
      return res.status(400).json({
        error: `Maximum of ${MAX_ATTACHMENTS_PER_GROUP} attachments per task exceeded`,
      });
    }

    next();
  } catch (err) {
    console.error("[Attachments] Pre-upload validation failed:", err);
    return res.status(500).json({ error: "Failed to validate todo group" });
  }
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, uploadDir);
  },
  filename: (_req, file, cb) => {
    const rawExt = path.extname(file.originalname).toLowerCase();
    // Sanitize file extension to prevent path or double-extension issues
    const safeExt = SAFE_EXT_REGEX.test(rawExt) ? rawExt : "";
    cb(null, uuidv7() + safeExt);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB limit
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (BLOCKED_EXTENSIONS.has(ext)) {
      return cb(new BadRequestError(`File type '${ext}' is not allowed`));
    }
    cb(null, true);
  },
});

// Upload attachment
router.post(
  "/:groupId",
  validateGroupBeforeUpload,
  upload.single("file"),
  (req: Request, res: Response) => {
    const { groupId } = req.params;
    const file = req.file;

    if (!file) {
      return res.status(400).json({ error: "No file uploaded" });
    }

    const sanitizedOriginalName = sanitizeOriginalName(file.originalname);
    const attachmentId = uuidv7();
    const createdAt = new Date().toISOString();

    try {
      // Re-verify existence and quota atomically in case of concurrent uploads
      const insertTx = db.transaction((): { ok: boolean; error?: string } => {
        const groupExists = db
          .prepare("SELECT id FROM todo_groups WHERE id = ?")
          .get(groupId);
        if (!groupExists) {
          return { ok: false, error: "Todo group not found" };
        }
        const countRow = db
          .prepare(
            "SELECT COUNT(*) as count FROM todo_attachments WHERE groupId = ?",
          )
          .get(groupId) as { count: number } | undefined;
        if ((countRow?.count ?? 0) >= MAX_ATTACHMENTS_PER_GROUP) {
          return {
            ok: false,
            error: `Maximum of ${MAX_ATTACHMENTS_PER_GROUP} attachments per task exceeded`,
          };
        }

        db.prepare(
          `INSERT INTO todo_attachments (id, groupId, originalName, filename, size, createdAt)
           VALUES (?, ?, ?, ?, ?, ?)`,
        ).run(
          attachmentId,
          groupId,
          sanitizedOriginalName,
          file.filename,
          file.size,
          createdAt,
        );
        return { ok: true };
      });

      const outcome = insertTx();
      if (!outcome.ok) {
        try {
          fs.unlinkSync(file.path);
        } catch {
          /* ignore */
        }
        const status = outcome.error === "Todo group not found" ? 404 : 400;
        return res.status(status).json({ error: outcome.error });
      }

      res.status(201).json({
        id: attachmentId,
        groupId,
        originalName: sanitizedOriginalName,
        filename: file.filename,
        size: file.size,
        createdAt,
      });
    } catch (err) {
      console.error("[Attachments] Failed to save attachment:", err);
      try {
        fs.unlinkSync(file.path);
      } catch {
        /* ignore cleanup errors */
      }
      res.status(500).json({ error: "Failed to save attachment" });
    }
  },
);

// Download attachment with original filename (authenticated)
router.get("/:id/download", (req: Request, res: Response) => {
  const { id } = req.params;

  try {
    const row = db
      .prepare(
        "SELECT filename, originalName FROM todo_attachments WHERE id = ?",
      )
      .get(id) as { filename: string; originalName: string } | undefined;
    if (!row) return res.status(404).json({ error: "Attachment not found" });

    const filePath = resolveSafeUploadPath(row.filename);
    if (!filePath || !fs.existsSync(filePath)) {
      return res.status(404).json({ error: "File not found on disk" });
    }

    res.setHeader("X-Content-Type-Options", "nosniff");
    res.download(filePath, row.originalName, (downloadErr) => {
      if (downloadErr) {
        console.error("Error downloading file:", downloadErr);
        if (!res.headersSent) {
          res.status(500).json({ error: "Error downloading file" });
        }
      }
    });
  } catch (err) {
    console.error("[Attachments] Failed to download attachment:", err);
    res.status(500).json({ error: "Failed to download attachment" });
  }
});

// Delete attachment
router.delete("/:id", (req: Request, res: Response) => {
  const { id } = req.params;

  try {
    const row = db
      .prepare("SELECT filename FROM todo_attachments WHERE id = ?")
      .get(id) as { filename: string } | undefined;
    if (!row) return res.status(404).json({ error: "Attachment not found" });

    db.prepare("DELETE FROM todo_attachments WHERE id = ?").run(id);

    const filePath = resolveSafeUploadPath(row.filename);
    if (filePath && fs.existsSync(filePath)) {
      try {
        fs.unlinkSync(filePath);
      } catch {
        /* ignore cleanup errors */
      }
    }

    res.json({ message: "Attachment deleted successfully" });
  } catch (err) {
    console.error("[Attachments] Failed to delete attachment:", err);
    res.status(500).json({ error: "Failed to delete attachment" });
  }
});

export default router;

import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import fs from "fs";
import path from "path";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const session = await getSession();
    if (!session || (session.role !== "ADMIN" && session.role !== "SUPER_ADMIN" && session.role !== "SUPER_ROOT_ADMIN")) {
      return NextResponse.json({ error: "Unauthorized administrative access" }, { status: 403 });
    }

    const formData = await req.formData();
    const file = formData.get("file") as File | null;

    if (!file) {
      return NextResponse.json({ error: "No image file provided in request" }, { status: 400 });
    }

    // Strictly allow raster image formats only (block SVG to prevent stored XSS)
    const mimeType = (file.type || "").toLowerCase();
    const allowedMime = ["image/png", "image/jpeg", "image/jpg", "image/webp", "image/gif"];
    const extMatch = file.name.toLowerCase().match(/\.(png|jpe?g|webp|gif)$/);
    if (!allowedMime.includes(mimeType) || !extMatch) {
      return NextResponse.json(
        { error: "Invalid file format. Only PNG, JPG, WebP, or GIF images are allowed." },
        { status: 400 }
      );
    }

    const maxSizeBytes = 10 * 1024 * 1024; // 10MB limit
    if (file.size > maxSizeBytes) {
      return NextResponse.json(
        { error: "Image file exceeds maximum allowable size (10MB)." },
        { status: 400 }
      );
    }

    const bytes = await file.arrayBuffer();
    const buffer = Buffer.from(bytes);

    // Verify file magic bytes match a supported raster image format
    const isPng = buffer.length >= 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
    const isJpeg = buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    const isGif = buffer.length >= 4 && buffer.toString("ascii", 0, 3) === "GIF";
    const isWebp = buffer.length >= 12 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP";
    if (!isPng && !isJpeg && !isGif && !isWebp) {
      return NextResponse.json(
        { error: "File contents do not match a valid PNG, JPG, GIF, or WebP image." },
        { status: 400 }
      );
    }

    const verifiedExt = isPng ? "png" : isJpeg ? "jpg" : isGif ? "gif" : "webp";
    const verifiedMime = isPng ? "image/png" : isJpeg ? "image/jpeg" : isGif ? "image/gif" : "image/webp";

    // Try saving to local public/uploads directory (works in local dev / persistent disk environments)
    try {
      const uploadsDir = path.join(process.cwd(), "public", "uploads");
      await fs.promises.mkdir(uploadsDir, { recursive: true });

      const filename = `announcement_${Date.now()}_${Math.random().toString(36).substring(2, 8)}.${verifiedExt}`;
      const destinationPath = path.join(uploadsDir, filename);

      await fs.promises.writeFile(destinationPath, buffer);

      const publicUrl = `/uploads/${filename}`;
      return NextResponse.json({
        success: true,
        url: publicUrl,
        filename,
      });
    } catch (fsError: any) {
      // In serverless environments (e.g. Vercel, AWS Lambda) /var/task is read-only
      // Seamlessly fall back to storing as an optimized Base64 Data URL
      console.warn("[Notice Upload] Local filesystem read-only or unavailable. Using Base64 Data URL fallback.", fsError?.message);

      const base64Data = buffer.toString("base64");
      const dataUrl = `data:${verifiedMime};base64,${base64Data}`;

      return NextResponse.json({
        success: true,
        url: dataUrl,
        filename: file.name,
      });
    }
  } catch (error: any) {
    console.error("[Notice Image Upload Error]", error);
    return NextResponse.json(
      { error: error.message || "Failed to process image upload" },
      { status: 500 }
    );
  }
}

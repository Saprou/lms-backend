import { v2 as cloudinary } from "cloudinary";

const configured =
  !!process.env.CLOUDINARY_CLOUD_NAME &&
  !!process.env.CLOUDINARY_API_KEY &&
  !!process.env.CLOUDINARY_API_SECRET;

if (configured) {
  cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET,
    secure: true,
  });
}

export function isCloudinaryConfigured() {
  return configured;
}

export async function uploadBuffer(
  buffer: Buffer,
  folder: string,
  resourceType: "image" | "video" | "auto" = "auto"
) {
  if (!configured) {
    return null;
  }

  return new Promise<{ url: string; publicId: string }>((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      { folder: `lms/${folder}`, resource_type: resourceType },
      (error, result) => {
        if (error || !result) {
          const message =
            typeof error === "object" && error && "message" in error
              ? String((error as { message: unknown }).message)
              : "Cloudinary upload failed";
          reject(new Error(message));
          return;
        }
        resolve({ url: result.secure_url, publicId: result.public_id });
      }
    );
    stream.end(buffer);
  });
}

export { cloudinary };

"use client";

import { useState } from "react";
import { toast } from "sonner";
import { z } from "zod";

interface UploadedFile {
  key: string;
  name: string;
  size: number;
  type: string;
  url: string;
}

interface UseUploadFileProps {
  onUploadComplete?(file: UploadedFile): void;
  onUploadError?(error: unknown): void;
}

interface UploadApiResponse {
  key: string;
  name: string;
  pathname: string;
  type: string;
  url: string;
}

function uploadToVercelBlob(
  file: File,
  onProgress: (progress: number) => void,
): Promise<UploadApiResponse> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const url = `/api/blog/upload?filename=${encodeURIComponent(file.name)}`;

    xhr.open("POST", url);
    xhr.setRequestHeader(
      "Content-Type",
      file.type || "application/octet-stream",
    );

    xhr.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable && event.total > 0) {
        const pct = Math.min(
          100,
          Math.round((event.loaded / event.total) * 100),
        );
        onProgress(pct);
      }
    });

    xhr.addEventListener("load", () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const data = JSON.parse(xhr.responseText) as UploadApiResponse;
          onProgress(100);
          resolve(data);
        } catch {
          reject(new Error("Invalid response from upload server."));
        }
        return;
      }

      try {
        const errData = JSON.parse(xhr.responseText) as { error?: string };
        reject(new Error(errData.error || `Upload failed (${xhr.status})`));
      } catch {
        reject(new Error(`Upload failed (${xhr.status})`));
      }
    });

    xhr.addEventListener("error", () => {
      reject(new Error("Network error while uploading file."));
    });

    xhr.addEventListener("abort", () => {
      reject(new Error("Upload was cancelled."));
    });

    xhr.send(file);
  });
}

export type { UploadedFile };

export function useUploadFile({
  onUploadComplete,
  onUploadError,
}: UseUploadFileProps = {}) {
  const [uploadedFile, setUploadedFile] = useState<UploadedFile>();
  const [uploadingFile, setUploadingFile] = useState<File>();
  const [progress, setProgress] = useState<number>(0);
  const [isUploading, setIsUploading] = useState(false);

  async function uploadFile(file: File): Promise<UploadedFile | undefined> {
    setIsUploading(true);
    setUploadingFile(file);
    setProgress(0);

    try {
      const result = await uploadToVercelBlob(file, (pct) => {
        setProgress(pct);
      });

      const uploaded: UploadedFile = {
        key: result.key,
        name: file.name,
        size: file.size,
        type: file.type || result.type,
        url: result.url,
      };

      setUploadedFile(uploaded);
      onUploadComplete?.(uploaded);

      return uploaded;
    } catch (error) {
      const message = getErrorMessage(error);
      toast.error(message);
      onUploadError?.(error);
      return undefined;
    } finally {
      setProgress(0);
      setIsUploading(false);
      setUploadingFile(undefined);
    }
  }

  return {
    isUploading,
    progress,
    uploadedFile,
    uploadFile,
    uploadingFile,
  };
}

export function getErrorMessage(err: unknown) {
  const unknownError = "Something went wrong, please try again later.";

  if (err instanceof z.ZodError) {
    return err.issues.map((issue) => issue.message).join("\n");
  }
  if (err instanceof Error && err.message.length > 0) {
    return err.message;
  }
  return unknownError;
}

export function showErrorToast(err: unknown) {
  return toast.error(getErrorMessage(err));
}

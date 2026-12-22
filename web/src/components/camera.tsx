"use client";

// A photo taken now, with this device's camera. There is no file input, so
// the gallery is never offered: the picture is a frame of the live camera.

import { useCallback, useEffect, useRef, useState } from "react";
import { Art, Button, cx } from "./ui";

/** Why the camera did not open, in plain words. */
export function cameraProblem(e: unknown): string {
  const name = e instanceof Error || (typeof e === "object" && e) ? (e as { name?: string }).name : "";
  if (name === "NotAllowedError" || name === "SecurityError") return "Camera is blocked. Allow the camera for this site in your browser settings, then try again.";
  if (name === "NotFoundError" || name === "OverconstrainedError") return "No camera found. Please use your phone.";
  if (name === "NotReadableError" || name === "AbortError") return "Another app is using the camera. Close it and try again.";
  return "The camera could not open. Please use your phone's browser.";
}

/** The current frame as a JPEG, at most `max` pixels on its longer side. */
async function grab(video: HTMLVideoElement, max = 1600): Promise<File | null> {
  const w = video.videoWidth;
  const h = video.videoHeight;
  if (!w || !h) return null;
  const scale = Math.min(1, max / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  canvas.getContext("2d")?.drawImage(video, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", 0.85));
  return blob ? new File([blob], `photo-${Date.now()}.jpg`, { type: "image/jpeg" }) : null;
}

/** `facing`: the camera that opens first; the other one is a tap away. */
export function CameraPhoto({ label, photo, onChange, error, facing = "environment" }: { label: string; photo: File | null; onChange: (f: File | null) => void; error?: string; facing?: "user" | "environment" }) {
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const alive = useRef(true);
  const [state, setState] = useState<"off" | "opening" | "live">("off");
  const [problem, setProblem] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [side, setSide] = useState(facing);

  const stop = useCallback(() => {
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
  }, []);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      stop();
    };
  }, [stop]);
  useEffect(() => () => void (preview && URL.revokeObjectURL(preview)), [preview]);

  const open = async (to = side) => {
    stop();
    setSide(to);
    setProblem(null);
    setState("opening");
    onChange(null);
    setPreview(null);
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error("unsupported");
      const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: to }, width: { ideal: 1600 } }, audio: false });
      if (!alive.current) return s.getTracks().forEach((t) => t.stop());
      stream.current = s;
      if (video.current) {
        video.current.srcObject = s;
        await video.current.play();
      }
      if (alive.current) setState("live");
    } catch (e) {
      stop();
      if (!alive.current) return;
      setState("off");
      setProblem(cameraProblem(e));
    }
  };
  const take = async () => {
    const f = video.current ? await grab(video.current) : null;
    if (!f) return setProblem("The photo did not work. Try again.");
    stop();
    setState("off");
    setProblem(null);
    setPreview(URL.createObjectURL(f));
    onChange(f);
  };

  return (
    <div role="group" aria-label={label} className="flex flex-col gap-2">
      <p className="text-body-md font-medium text-text-secondary">{label}</p>
      <div className={cx("overflow-hidden rounded-card border bg-background", error || problem ? "border-error" : "border-rim")}>
        <video ref={video} playsInline muted aria-label="Camera" className={cx("max-h-[60dvh] w-full bg-black object-contain", state !== "live" && "hidden")} />
        {/* eslint-disable-next-line @next/next/no-img-element -- local preview of a blob URL */}
        {photo && preview && <img src={preview} alt="Your photo" className="max-h-72 w-full object-contain" />}
        {state !== "live" && !photo && (
          <div className="grid place-items-center gap-1 px-4 pb-2 pt-6 text-center">
            <Art name="camera" size={34} />
          </div>
        )}
        <div className="flex flex-wrap justify-center gap-2 p-3">
          {state === "live" ? (
            <>
            <Button type="button" onClick={() => void take()}>
              Take photo
            </Button>
            <Button type="button" variant="outlined" onClick={() => void open(side === "user" ? "environment" : "user")}>
              Switch camera
            </Button>
            </>
          ) : (
            <Button type="button" variant={photo ? "outlined" : "filled"} busy={state === "opening"} onClick={() => void open()}>
              {photo ? "Take again" : "Open camera"}
            </Button>
          )}
        </div>
      </div>
      {(problem || error) && (
        <p role="alert" className="text-body-sm text-error">
          {problem ?? error}
        </p>
      )}
    </div>
  );
}

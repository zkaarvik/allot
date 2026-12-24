import { useEffect, useRef, useState } from "react";
import { useWide } from "../accounts/rows";
import { errorMessage } from "../lib/errorMessage";
import { showToast } from "../lib/toast";
import { Button } from "../ui/Button";
import { type Receipt, receiptText } from "./receipt";
import { drawReceipt, RECEIPT_WIDTH } from "./drawReceipt";

const canCopy = () => typeof ClipboardItem !== "undefined" && typeof navigator.clipboard?.write === "function";
const canShare = (file: File) => typeof navigator.canShare === "function" && navigator.canShare({ files: [file] });

function save(file: File) {
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * The receipt as the image that's sent, with buttons to copy it into a message, or to save it (on a phone, to
 * share it to another app). The file is made before any press: Safari copies and shares only straight from one.
 */
export function ReceiptImage({ receipt }: { receipt: Receipt }) {
  const wide = useWide();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const words = receiptText(receipt);
  // The receipt is worked out again as the screen renders, so it's drawn again only when it says something else.
  const drawn = JSON.stringify(receipt);

  useEffect(() => {
    let current = true;
    const r = JSON.parse(drawn) as Receipt;
    const name = r.tabName
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, "-")
      .replace(/^-|-$/g, "");
    drawReceipt(canvas.current!, r).then(
      (blob) => current && setFile(new File([blob], `allot-${name || "receipt"}.png`, { type: "image/png" })),
      (error: unknown) => current && setProblem(errorMessage(error)),
    );
    return () => {
      current = false;
    };
  }, [drawn]);

  async function copy(image: File) {
    setProblem(null);
    try {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": image })]);
      showToast({ message: "Copied the image. Paste it into a message." });
    } catch {
      setProblem(`The browser didn't allow copying. ${wide ? "Save" : "Share"} the image instead.`);
    }
  }

  async function share(image: File) {
    setProblem(null);
    try {
      await navigator.share({ files: [image] });
    } catch (error) {
      // Closing the share sheet isn't a problem.
      if (!(error instanceof DOMException && error.name === "AbortError")) save(image);
    }
  }

  const shares = !wide && file !== null && canShare(file);
  return (
    <section aria-label="Receipt" className="flex flex-col gap-3" style={{ maxWidth: RECEIPT_WIDTH }}>
      <canvas ref={canvas} role="img" aria-label={words} className="h-auto w-full rounded-panel" />
      <div className="flex flex-wrap gap-2">
        {canCopy() && (
          <Button variant="primary" isDisabled={!file} onPress={() => file && void copy(file)}>
            Copy image
          </Button>
        )}
        <Button isDisabled={!file} onPress={() => file && (shares ? void share(file) : save(file))}>
          {shares ? "Share image" : "Save image"}
        </Button>
      </div>
      {problem && (
        <p role="alert" className="text-negative">
          {problem}
        </p>
      )}
    </section>
  );
}

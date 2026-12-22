import { PAD, SIGN_PATH } from "@/lib/forms";
import { signFont } from "@/lib/sign-font";

/**
 * A signature as it was given: pen strokes drawn back as a line, or a typed
 * name written out in a hand. Strokes are drawn from M and L moves only, so
 * nothing stored can run as markup.
 */
export function Signature({ method, path, name, className = "" }: { method: string | null; path: string | null; name: string | null; className?: string }) {
  if (method === "drawn" && path && SIGN_PATH.test(path)) {
    return (
      <svg className={`signature ${className}`} viewBox={`0 0 ${PAD.width} ${PAD.height}`} role="img" aria-label={`Signature of ${name ?? "the signer"}`}>
        <path d={path} fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (method === "typed" && name) {
    return (
      <span className={`signature typed ${signFont.className} ${className}`} role="img" aria-label={`Signature of ${name}, typed`}>
        {name}
      </span>
    );
  }
  return null;
}

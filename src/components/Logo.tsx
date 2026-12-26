import Image from "next/image";

/** The brand's K icon, also served as the favicon (src/app/icon.png). */
export const LOGO_MARK_SRC = "/brand/kairen-k.png";

export function LogoMark({ className = "" }: { className?: string }) {
  // Fixed intrinsic size so the box is reserved before the image loads; the className sets the rendered size.
  return <Image src={LOGO_MARK_SRC} alt="" aria-hidden="true" width={64} height={64} className={className} />;
}

export function Logo({
  className = "",
  tone = "dark",
}: {
  className?: string;
  tone?: "dark" | "light";
}) {
  return (
    <span className={`inline-flex items-center gap-2.5 ${className}`}>
      <LogoMark className="h-8 w-8 shrink-0" />
      <span
        className={`text-[17px] font-bold tracking-wide uppercase ${
          tone === "dark" ? "text-foreground" : "text-white"
        }`}
      >
        Kairen
      </span>
    </span>
  );
}

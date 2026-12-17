import Image from "next/image";
import { ArrowUpRight } from "lucide-react";
import { playListing } from "@/lib/one-access";
import styles from "./one-android-gate.module.css";

function AppIllustration() {
  return (
    <svg className={styles.art} viewBox="0 0 360 186" aria-hidden="true">
      <defs>
        <linearGradient id="device" x2=".9" y2="1">
          <stop stopColor="#464476" /><stop offset="1" stopColor="#14182e" />
        </linearGradient>
        <linearGradient id="screen" x2="0" y2="1">
          <stop stopColor="#fff" /><stop offset="1" stopColor="#fff4f0" />
        </linearGradient>
        <linearGradient id="parcel" x2="1" y2="1">
          <stop stopColor="#ffbf60" /><stop offset="1" stopColor="#ff772c" />
        </linearGradient>
      </defs>
      <circle cx="180" cy="102" r="81" fill="#ffdfcf" />
      <circle cx="180" cy="102" r="67" fill="#ffede0" />
      <path d="M20 138C28 89 81 137 91 89S22 61 62 92C103 124 218 151 287 83" stroke="#f38a55" fill="none" strokeWidth="2" strokeLinecap="round" strokeDasharray="4 6" />
      <g strokeWidth="2.5" strokeLinecap="round" fill="none">
        <path d="M108 34v12m-6-6h12M295 117v9m-4.5-4.5h9" stroke="#fd854b" />
        <path d="M269 36v9m-4.5-4.5h9M66 146v6m-3-3h6" stroke="#8272c5" />
      </g>
      <ellipse cx="182" cy="168" rx="101" ry="8" fill="#5e355d" opacity=".1" />
      <g transform="rotate(8 180 93)">
        <rect x="136" y="13" width="91" height="154" rx="19" fill="#14182e" />
        <rect x="133" y="11" width="91" height="154" rx="19" fill="url(#device)" />
        <rect x="139" y="17" width="79" height="142" rx="14" fill="url(#screen)" />
        <rect x="166" y="22" width="25" height="5" rx="3" fill="#212342" />
        <image href="/app-icons/icon-192.png" x="153" y="48" width="51" height="51" />
        <rect x="156" y="114" width="45" height="5" rx="2.5" fill="#dad6e5" />
        <rect x="164" y="124" width="29" height="4" rx="2" fill="#ebe3e6" />
        <rect x="165" y="151" width="27" height="3" rx="2" fill="#252742" />
      </g>
      <g transform="translate(87 103)">
        <path fill="#ffcb83" d="M0 12 34 0 68 12 34 25Z" />
        <path fill="url(#parcel)" d="M0 12 34 25V66L0 51Z" />
        <path fill="#ef6324" d="M34 25 68 12V51L34 66Z" />
        <path fill="#fff1cb" d="M13 7 23 4 56 17V31L46 35V20Z" />
        <path d="m7 41 16 7m-16-2 10 4" stroke="#ae481c" strokeWidth="2" />
      </g>
      <g transform="translate(212 45)">
        <circle cx="24" cy="26" r="23" fill="#232249" opacity=".1" />
        <circle cx="24" cy="22" r="22" fill="#fff" />
        <circle cx="24" cy="22" r="18" fill="#169b78" />
        <path d="m16 22 5 5 11-11" stroke="white" strokeWidth="3.5" fill="none" strokeLinecap="round" strokeLinejoin="round" />
      </g>
    </svg>
  );
}

export function OneAndroidGate({ action }: { action: "install" | "update" }) {
  const update = action === "update";
  return (
    <main className={styles.page}>
      <section className={styles.card} aria-labelledby="one-android-title">
        <div className={styles.hero}>
          <div className={styles.brand}>
            <Image src="/dropx-logo.png" alt="DropX" width={92} height={32} priority />
            <b>ONE</b>
          </div>
          <AppIllustration />
        </div>
        <div className={styles.body}>
          <h1 id="one-android-title">{update ? "Update to continue" : "Continue in the app"}</h1>
          <p>{update
            ? "Update DropX One in Google Play, then reopen the app to continue."
            : "DropX One is no longer available in this browser. Download the app to continue."}</p>
          <a className={styles.download} href={playListing} referrerPolicy="no-referrer">
            {update ? "Update on Google Play" : "Download on Google Play"}<ArrowUpRight aria-hidden="true" size={19} />
          </a>
          {!update && <p className={styles.hint}>Already installed? Tap <strong>Open</strong> in Google Play.</p>}
        </div>
        <footer className={styles.links}>
          <a href="/privacy-policy">Privacy policy</a>
          <a href="/account-deletion">Account deletion</a>
        </footer>
      </section>
    </main>
  );
}

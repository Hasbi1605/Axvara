import type { ReactNode } from "react";
import styles from "./WalletCard.module.css";

export function WalletCard({
  title,
  amount,
  description,
  bronze = false,
  tag,
  children,
}: {
  title: string;
  amount: string;
  description: string;
  bronze?: boolean;
  tag?: string;
  children: ReactNode;
}) {
  const cardTag = tag ?? (bronze ? "AFFILIATE" : "BELANJA");
  return (
    <section className={styles.wallet} aria-label={title}>
      <div className={`${styles.card} ${bronze ? styles.bronze : styles.graphite}`}>
        <svg aria-hidden="true" className={styles.ornament} viewBox="0 0 420 185" fill="none" preserveAspectRatio="xMidYMid slice">
          <circle cx="356" cy="34" r="64" stroke="currentColor" strokeWidth="0.75" strokeOpacity="0.65" />
          <circle cx="356" cy="34" r="102" stroke="currentColor" strokeWidth="0.75" strokeOpacity="0.4" />
          <circle cx="356" cy="34" r="144" stroke="currentColor" strokeWidth="0.6" strokeOpacity="0.22" />
          <path d="M210 185L395 0" stroke="currentColor" strokeWidth="0.6" strokeOpacity="0.25" />
          <path d="M255 185L420 20" stroke="currentColor" strokeWidth="0.6" strokeOpacity="0.18" />
          <g transform="translate(302 82)" stroke="currentColor" strokeWidth="0.9" strokeOpacity="0.32" strokeLinejoin="round">
            <polygon points="44,6 82,72 6,72" />
            <line x1="44" y1="6" x2="44" y2="49" />
            <line x1="44" y1="49" x2="6" y2="72" />
            <line x1="44" y1="49" x2="82" y2="72" />
          </g>
        </svg>

        <div className={styles.top}>
          <span className={styles.brandGroup}>
            <span>AXVARA</span>
            <span className={styles.tag}>{cardTag}</span>
          </span>
          <img src="/brand/axvara-mark.svg" width="26" height="24" alt="" />
        </div>

        <div className={styles.chipRow} aria-hidden="true">
          <div className={styles.chip}>
            <i />
          </div>
          <svg className={styles.contactless} viewBox="0 0 18 18" width="15" height="15" fill="none">
            <path d="M5.5 6.4a4.2 4.2 0 0 1 0 5.2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
            <path d="M8.6 4.4a7.4 7.4 0 0 1 0 9.2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
            <path d="M11.7 2.4a10.6 10.6 0 0 1 0 13.2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          </svg>
        </div>

        <div className={styles.bottomRow}>
          <div className={styles.balance}>
            <span>{title}</span>
            <strong className="cx-num">{amount}</strong>
          </div>
          <span className={styles.metaFooter} aria-hidden="true">
            AXVARA PAY · IDR
          </span>
        </div>
      </div>

      <p className={styles.description}>{description}</p>
      {children ? <div className={styles.actions}>{children}</div> : null}
    </section>
  );
}

"use client";

import Image from "next/image";
import { useState } from "react";
import { Pause, Play } from "lucide-react";
import { useConsolePreferences } from "./ConsolePreferences";
import s from "./AuthCollection.module.css";

const appArt = (...ids: string[]) => ids.map(id => `/icons/${id}.svg`);
const socialArt = (...ids: string[]) => ids.map(id => `/icons/platforms/${id}.svg`);
const gameArt = (...ids: string[]) => ids.map(id => `/brand/games/auth/${id}.webp`);
const lightMarks = new Set(appArt("openai", "notion", "capcut"));

const collection = [
  { name: "Apps", art: appArt("netflix", "spotify", "openai", "canva", "anthropic", "googlegemini", "adobe", "perplexity") },
  { name: "Social", art: socialArt("discord", "twitch", "x", "linkedin", "telegram", "pinterest", "soundcloud", "reddit") },
  { name: "Games", art: gameArt("mobile-legends", "free-fire", "pubg-mobile", "genshin-impact", "honkai-star-rail", "valorant", "roblox", "honor-of-kings") },
  { name: "Tools", art: appArt("notion", "capcut", "nordvpn", "youtube", "canva", "perplexity", "googlegemini", "openai") },
  { name: "Pedia", art: socialArt("instagram", "tiktok", "youtube", "threads", "facebook", "whatsapp", "shopee", "kick") },
];

export default function AuthCollection() {
  const { t } = useConsolePreferences();
  const [paused, setPaused] = useState(false);
  return (
    <aside className={s.poster} aria-label={t("Koleksi AXVARA", "AXVARA collection")} data-paused={paused}>
      <header className={s.mast}>
        <span>Market <i>/</i> Games <i>/</i> Pedia</span>
        <button type="button" className={s.motion} onClick={() => setPaused(value => !value)}
          aria-label={paused ? t("Putar animasi koleksi", "Play collection animation") : t("Jeda animasi koleksi", "Pause collection animation")}>
          {paused ? <Play size={14} /> : <Pause size={14} />}
        </button>
      </header>
      <div className={s.art} aria-hidden="true">
        <div className={s.rack}>
          <div className={s.lanes}>
            {collection.map(({ name, art }) => (
              <div key={name} className={s.strip} data-strip={name}>
                <div className={s.track}>
                  {/* The extra copy covers the tilted edges. Each cycle includes its trailing gap. */}
                  {[0, 1, 2].map(copy => (
                    <div key={copy} className={s.cycle}>
                      {art.map(src => (
                        <span key={src} className={s.tile}>
                          <Image unoptimized src={src} width={100} height={name === "Games" ? 150 : 100} alt=""
                            className={lightMarks.has(src) ? s.lightMark : undefined} loading="lazy" decoding="async" fetchPriority="low" />
                        </span>
                      ))}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
        <div className={s.mascot}>
          <Image unoptimized src="/console/axvara-mascot-affiliate.webp" width={700} height={700} alt="" loading="eager" />
        </div>
      </div>
      <div className={s.signature} aria-hidden="true">AXVARA</div>
    </aside>
  );
}

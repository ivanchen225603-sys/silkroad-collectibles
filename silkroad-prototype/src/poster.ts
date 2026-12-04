import { compactHash, type RarityCode } from "./commerce";

export { compactHash };

export type DisplayCollectible = {
  title: string;
  art: string;
  rarity: Exclude<RarityCode, "BOX">;
  serial: string;
  edition: string;
  description: string;
  series?: string;
  issuer?: string;
  hash?: string;
  badge?: boolean;
};

const width = 420;
const height = 640;
const accents = { SSR: "#9edccd", UR: "#a7e0c7", SR: "#d1b4ef", N: "#e8c897" };

export async function renderPoster(card: DisplayCollectible): Promise<Blob> {
  const art = new Image();
  art.src = card.art;
  await art.decode();
  const canvas = document.createElement("canvas");
  canvas.width = width * 2;
  canvas.height = height * 2;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Canvas unavailable");
  if ("fonts" in document) await document.fonts.ready;
  context.scale(2, 2);

  const ground = context.createRadialGradient(312, 110, 40, 210, 280, 440);
  ground.addColorStop(0, "#283432");
  ground.addColorStop(.49, "#132025");
  ground.addColorStop(1, "#090d16");
  context.fillStyle = ground;
  context.fillRect(0, 0, width, height);

  context.strokeStyle = "rgba(221,177,98,.11)";
  context.lineWidth = .55;
  for (let offset = -400; offset < 420; offset += 21) {
    context.beginPath();
    context.moveTo(offset, 640);
    context.lineTo(offset + 570, 0);
    context.stroke();
  }
  const foil = context.createLinearGradient(20, 15, 402, 604);
  foil.addColorStop(0, "#846139");
  foil.addColorStop(.27, "#ffe3a3");
  foil.addColorStop(.58, "#765b3d");
  foil.addColorStop(.89, "#e5bd70");
  foil.addColorStop(1, "#927141");
  context.strokeStyle = foil;
  context.lineWidth = 1.5;
  context.strokeRect(16, 16, 388, 608);
  context.lineWidth = .55;
  context.strokeRect(23, 23, 374, 594);

  context.textAlign = "center";
  context.fillStyle = "#f7dfab";
  context.font = '600 25px "Songti SC", "SimSun", serif';
  context.fillText(card.series || "丝路幻境 · 第一季", 210, 68, 350);

  context.save();
  context.beginPath();
  context.rect(39, 95, 342, 312);
  context.clip();
  context.fillStyle = "#0b1019";
  context.fillRect(39, 95, 342, 312);
  const scale = card.badge
    ? Math.min(342 / art.naturalWidth, 312 / art.naturalHeight)
    : Math.max(342 / art.naturalWidth, 312 / art.naturalHeight);
  const artWidth = art.naturalWidth * scale;
  const artHeight = art.naturalHeight * scale;
  context.drawImage(art, 210 - artWidth / 2, 251 - artHeight / 2, artWidth, artHeight);
  context.restore();
  context.strokeStyle = foil;
  context.lineWidth = 1;
  context.strokeRect(39, 95, 342, 312);

  const badgeText = card.badge ? "勋章" : card.rarity;
  context.fillStyle = "#131923";
  context.fillRect(305, 110, 59, 28);
  context.strokeStyle = accents[card.rarity];
  context.strokeRect(305, 110, 59, 28);
  context.fillStyle = accents[card.rarity];
  context.font = '700 13px "Microsoft YaHei", sans-serif';
  context.fillText(badgeText, 334.5, 129, 53);

  context.fillStyle = "#fff0d4";
  context.font = '700 25px "Songti SC", "SimSun", serif';
  context.fillText(card.title, 210, 454, 342);
  context.fillStyle = "#dfbd7c";
  context.font = '600 15px "Microsoft YaHei", sans-serif';
  context.fillText(card.badge ? "创世大藏家 · 永久纪念" : "藏品编号 " + card.serial, 210, 486, 340);
  context.strokeStyle = foil;
  context.beginPath();
  context.moveTo(39, 524);
  context.lineTo(381, 524);
  context.stroke();

  context.font = '14px "Microsoft YaHei", sans-serif';
  context.fillStyle = "#c4bba9";
  context.fillText(card.hash ? "存证 " + compactHash(card.hash) : "丝路幻境 · 敦煌数字典藏", 210, 557, 340);
  const date = new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  context.fillText(card.issuer ? `${card.issuer} · ${date}` : `生成日期 ${date}`, 210, 589, 340);

  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => {
      if (blob) resolve(blob);
      else reject(new Error("PNG generation failed"));
    }, "image/png");
  });
}

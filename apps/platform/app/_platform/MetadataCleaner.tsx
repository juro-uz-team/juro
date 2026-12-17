"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Download, FilePlus2, Fingerprint, History, ImageOff, LockKeyhole, ShieldCheck, TriangleAlert } from "lucide-react";
import type { PlatformLocale } from "../../lib/platform/routing";
import { cleanCopy } from "../../lib/metadata-cleaner/clean";
import { WorkspaceTitle } from "./WorkspaceTitle";
import { documentTools } from "./document-tools";
import "./metadata-cleaner.css";

const copy = {
  ru: {
    intro: "Создайте отдельную копию для отправки. Оригинал останется без изменений.",
    private: "Файл остаётся на устройстве", drop: "Перетащите файл сюда", choose: "Выбрать файл",
    busy: "Готовим копию…", ready: "Копия готова", save: "Скачать копию", again: "Другой файл",
    plan: "Без ограничений по количеству · до", mb: "МБ", title: "Что изменится в копии", imageTitle: "Что изменится в снимке",
    items: [
      ["Свойства документа", "Удалим имена авторов, компанию, даты, шаблон, локальные ссылки и служебные данные."],
      ["Правки и комментарии", "Примем правки и удалим обсуждения. Останется итоговый текст с оформлением и веб-ссылками."],
      ["Данные снимков", "Уберём EXIF, координаты GPS и комментарии, сохранив качество изображения."],
    ],
    notice: "Перед отправкой проверьте видимый текст и изображения. Имена в них сохраняются.",
    errors: {
      size: "Файл превышает лимит тарифа. Выберите файл до", format: "Выберите один файл DOCX, JPEG или PNG.",
      protected: "Нужна копия без подписи, макросов и вложенных объектов.",
      orientation: "Поворот фото задан в EXIF. Сначала сохраните его в нужной ориентации.",
      embedded: "В документе есть неподдерживаемый объект. Используйте встроенные изображения JPEG или PNG.",
      linked: "В документе есть внешние объекты. Вставьте их в сам документ.",
      invalid: "Не удалось безопасно создать копию. Проверьте файл, снимите пароль или сохраните заново без сложных правок.",
    },
  },
  uz: {
    intro: "Yuborish uchun alohida nusxa yarating. Asl fayl o‘zgarishsiz qoladi.",
    private: "Fayl qurilmangizda qoladi", drop: "Faylni bu yerga tashlang", choose: "Fayl tanlash",
    busy: "Nusxa tayyorlanmoqda…", ready: "Nusxa tayyor", save: "Nusxani yuklab olish", again: "Boshqa fayl",
    plan: "Fayllar soni cheklanmagan · har biri ko‘pi bilan", mb: "MB", title: "Nusxada nima o‘zgaradi", imageTitle: "Rasmda nima o‘zgaradi",
    items: [
      ["Hujjat xususiyatlari", "Mualliflar, kompaniya, sanalar, andoza, mahalliy havolalar va xizmat ma’lumotlari o‘chiriladi."],
      ["Tuzatish va izohlar", "Tuzatishlar qabul qilinadi, izohlar o‘chiriladi. Yakuniy matn, format va veb-havolalar saqlanadi."],
      ["Rasm ma’lumotlari", "EXIF, GPS koordinatalari va izohlar rasm sifatini o‘zgartirmasdan olib tashlanadi."],
    ],
    notice: "Yuborishdan oldin matn va rasmlarni tekshiring. Ulardagi ismlar saqlanadi.",
    errors: {
      size: "Fayl juda katta. Tarif bo‘yicha eng katta hajm", format: "Bitta DOCX, JPEG yoki PNG faylini tanlang.",
      protected: "Imzo, makros va ichki obyektlarsiz nusxa tanlang.",
      orientation: "Rasm burilishi EXIF orqali belgilangan. Avval rasmni kerakli yo‘nalishda saqlang.",
      embedded: "Hujjatdagi obyekt qo‘llab-quvvatlanmaydi. JPEG yoki PNG rasmlaridan foydalaning.",
      linked: "Hujjatda tashqi obyektlar bor. Ularni hujjat ichiga joylang.",
      invalid: "Nusxani xavfsiz yaratib bo‘lmadi. Faylni tekshiring, parolni olib tashlang yoki tuzatishlarni qabul qilib qayta saqlang.",
    },
  },
  en: {
    intro: "Make a separate copy to share. Your original stays intact.",
    private: "Your file stays on this device", drop: "Drop a file here", choose: "Choose file",
    busy: "Preparing your copy…", ready: "Your copy is ready", save: "Download copy", again: "Another file",
    plan: "Unlimited files · up to", mb: "MB", title: "What changes in the copy", imageTitle: "What changes in the photo",
    items: [
      ["Document properties", "Remove authors, company, dates, template, local file links and hidden properties."],
      ["Edits and comments", "Accept edits and remove comments. Keep the final text, formatting and web links."],
      ["Photo details", "Strip EXIF, GPS coordinates and comments without losing image quality."],
    ],
    notice: "Check visible text and images before sharing. Names in them will remain.",
    errors: {
      size: "This file exceeds your plan limit. Choose a file up to", format: "Choose one DOCX, JPEG or PNG file.",
      protected: "Choose a copy without signatures, macros or embedded objects.",
      orientation: "This photo relies on EXIF for rotation. Save it upright first.",
      embedded: "Unsupported object in this document. Use embedded JPEG or PNG images.",
      linked: "This document links to external objects. Embed them in the document first.",
      invalid: "Couldn’t safely create a copy. Check the file, remove any password or save again with edits accepted.",
    },
  },
};

export function MetadataCleaner({ locale, maxBytes }: { locale: PlatformLocale; maxBytes: number }) {
  const t = copy[locale];
  const limit = maxBytes / 1_000_000 + " " + t.mb;
  const input = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<{ file: File; url: string }>();
  useEffect(() => () => { if (result) URL.revokeObjectURL(result.url); }, [result]);

  async function prepare(files: FileList) {
    if (busy || result || !files.length) return;
    setError("");
    setBusy(true);
    try {
      if (files.length !== 1) throw new Error("format");
      const file = await cleanCopy(files[0], maxBytes);
      setResult({ file, url: URL.createObjectURL(file) });
    } catch (cause) {
      const code = cause instanceof Error ? cause.message : "";
      setError(code === "size" ? t.errors.size + " " + limit :
        Object.hasOwn(t.errors, code) ? t.errors[code as keyof typeof t.errors] : t.errors.invalid);
    } finally {
      setBusy(false);
    }
  }

  const image = result?.file.type.startsWith("image");
  return <div className="workspace-page cleaner">
    <WorkspaceTitle icon={<ShieldCheck />} title={documentTools[locale].clean} description={t.intro} />
    <div className="cleaner-panel">
      <section className="cleaner-action">
        <div className={drag ? "cleaner-drop dragging" : "cleaner-drop"}
          onDragOver={event => { event.preventDefault(); if (!busy && !result) setDrag(true); }}
          onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDrag(false); }}
          onDrop={event => { event.preventDefault(); setDrag(false); void prepare(event.dataTransfer.files); }}>
          <div className="cleaner-paper" aria-hidden="true">
            <Fingerprint strokeWidth={1.3} />
            <span>{result ? <Check /> : <ShieldCheck />}</span>
          </div>
          <h2 role="status">{busy ? t.busy : result ? t.ready : t.drop}</h2>
          <p>{result ? result.file.name : "DOCX · JPEG · PNG"}</p>
          <input ref={input} type="file" hidden accept=".docx,.jpg,.jpeg,.png" onChange={event => {
            if (event.target.files) void prepare(event.target.files);
            event.target.value = "";
          }} />
          {result ? <>
            <a className="btn btn-primary" href={result.url} download={result.file.name}><Download />{t.save}</a>
            <button className="cleaner-reset" onClick={() => setResult(undefined)}>{t.again}</button>
          </> : <button type="button" className="btn btn-primary" disabled={busy}
            onClick={() => input.current?.click()}><FilePlus2 />{t.choose}</button>}
          {error && <p className="cleaner-error" role="alert"><TriangleAlert />{error}</p>}
          {!result && <small>{t.plan} {limit}</small>}
        </div>
        <strong><LockKeyhole />{t.private}</strong>
      </section>
      <section className="cleaner-detail">
        <h2>{image ? t.imageTitle : t.title}</h2>
        {[Fingerprint, History, ImageOff].map((Icon, index) => image && index !== 2 ? null :
          <div key={index}><Icon aria-hidden="true" /><div><h3>{t.items[index][0]}</h3><p>{t.items[index][1]}</p></div></div>)}
        <p>{t.notice}</p>
      </section>
    </div>
  </div>;
}

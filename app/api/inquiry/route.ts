import { NextResponse } from 'next/server';
import { z } from 'zod';
import { randomUUID } from 'crypto';
import { destinations } from '@/data/destinations';
import { allowRequest, readJson, safeText } from '@/lib/request-guard';
import { listPublished, saveInquiry } from '@/lib/tour-store';
import { line, notifyTelegram, telegramConfig } from '@/lib/telegram';

const detailsSchema = (slugs: string[]) => z.object({
  activity: z.string().refine((slug) => slug === 'custom' || slugs.includes(slug)),
  destination: z.string().refine((slug) => !slug || destinations.some((place) => place.slug === slug)),
  specialRequest: safeText(3000),
  preferredDate: safeText(120, 1),
  groupSize: z.number().int().min(1).max(100),
  flexible: z.boolean(),
  phone: safeText(50, 5),
  contactMethod: z.enum(['Email', 'WhatsApp']),
}).strict();
const inquirySchema = z.object({
  name: safeText(120, 1),
  email: z.string().trim().email().max(254),
  message: z.string().max(6000),
  website: z.string().max(200).optional(),
}).strict();

export async function POST(request: Request) {
  if (!allowRequest(request, 'inquiry')) return NextResponse.json({ error: 'Please try again shortly.' }, { status: 429 });
  try {
    const payload = inquirySchema.safeParse(await readJson(request));
    if (!payload.success) return NextResponse.json({ error: 'Invalid inquiry' }, { status: 400 });
    if (payload.data.website) return NextResponse.json({ ok: true, stored: false });
    // A catalog read failure must not reject a real inquiry: fall back to accepting any tour slug.
    const tours = await listPublished().catch((error) => {
      console.error('Inquiry: tour catalog read failed', error instanceof Error ? error.message : 'error');
      return null;
    });
    const parsedMessage = JSON.parse(payload.data.message) as { activity?: unknown };
    const slugs = tours ? tours.map((tour) => tour.slug) : [String(parsedMessage.activity ?? '')];
    const details = detailsSchema(slugs).safeParse(parsedMessage);
    if (!details.success) return NextResponse.json({ error: 'Invalid trip details' }, { status: 400 });
    const trip = details.data;
    const fields = [
      line('Имя', payload.data.name),
      line('Почта', payload.data.email),
      line('Телефон', trip.phone),
      line('Связаться через', trip.contactMethod),
      line('Тур', trip.activity === 'custom' ? 'Индивидуальный маршрут' : tours?.find((tour) => tour.slug === trip.activity)?.title ?? trip.activity),
      line('Направление', destinations.find((place) => place.slug === trip.destination)?.name),
      line('Даты', `${trip.preferredDate}${trip.flexible ? ' (гибко)' : ''}`),
      line('Человек', trip.groupSize),
      line('Пожелания', trip.specialRequest),
    ].filter(Boolean);
    await notifyTelegram(['<b>Новая заявка на тур</b>', '', ...fields, '', `Админка: ${telegramConfig().siteUrl}/admin/inquiries`]);
    const stored = await saveInquiry({
      id: randomUUID(),
      at: new Date().toISOString(),
      kind: 'trip',
      name: payload.data.name,
      email: payload.data.email,
      phone: details.data.phone,
      tour: details.data.activity,
      date: details.data.preferredDate,
      groupSize: details.data.groupSize,
      message: details.data.specialRequest,
    }).catch(() => false);
    return NextResponse.json({ ok: true, stored });
  } catch { return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 }); }
}

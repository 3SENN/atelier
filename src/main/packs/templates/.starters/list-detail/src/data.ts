// Sample requests, shaped like the real thing, so every state shows from the first look. Each is marked
// sample: the app says so over the list, and Clear samples takes them away.

export type RequestStatus = 'open' | 'waiting' | 'done'
export type Topic = 'billing' | 'order' | 'question'

export interface Message {
  from: 'them' | 'me'
  text: string
  at: string
}

export interface Request {
  id: string
  name: string
  email: string
  subject: string
  topic: Topic
  status: RequestStatus
  at: string
  messages: Message[]
  /** One of the examples the app starts with. */
  sample?: boolean
}

export const REQUESTS: Request[] = [
  {
    id: 'r1',
    sample: true,
    name: 'Priya Nair',
    email: 'priya@nair.example',
    subject: 'Wrong grind in my last order',
    topic: 'order',
    status: 'open',
    at: '2026-12-10T09:12',
    messages: [{ from: 'them', at: '2026-12-10T09:12', text: 'Hi! My order #4118 arrived today, but the beans are ground for espresso and I asked for whole beans. Could you send a replacement bag? Happy to send this one back.' }],
  },
  {
    id: 'r2',
    sample: true,
    name: 'Jonas Weber',
    email: 'jonas@weber.example',
    subject: 'Invoice for the café order',
    topic: 'billing',
    status: 'open',
    at: '2026-12-10T08:40',
    messages: [{ from: 'them', at: '2026-12-10T08:40', text: 'Could you send the invoice for last week’s wholesale order with our VAT number on it? It’s DE 812 345 678. Thanks!' }],
  },
  {
    id: 'r3',
    sample: true,
    name: 'Chloé Dubois',
    email: 'chloe@dubois.example',
    subject: 'Do you ship to Belgium?',
    topic: 'question',
    status: 'waiting',
    at: '2026-12-09T16:05',
    messages: [
      { from: 'them', at: '2026-12-09T15:30', text: 'Bonjour, do you ship to Brussels, and how long does it take?' },
      { from: 'me', at: '2026-12-09T16:05', text: 'We do! Orders before 2 pm leave the same day and usually arrive in two to three working days. Shall I set up your first order?' },
    ],
  },
  {
    id: 'r4',
    sample: true,
    name: 'Kofi Mensah',
    email: 'kofi@mensah.example',
    subject: 'Subscription: skip January',
    topic: 'order',
    status: 'open',
    at: '2026-12-09T11:22',
    messages: [{ from: 'them', at: '2026-12-09T11:22', text: 'I’m away for most of January. Can I skip that month’s delivery and pick up again in February?' }],
  },
  {
    id: 'r5',
    sample: true,
    name: 'Marta Kowalska',
    email: 'marta@kowalska.example',
    subject: 'Refund received, thank you',
    topic: 'billing',
    status: 'done',
    at: '2026-12-08T14:47',
    messages: [{ from: 'them', at: '2026-12-08T14:47', text: 'Just to say the refund came through. Thanks for sorting it so quickly!' }],
  },
]

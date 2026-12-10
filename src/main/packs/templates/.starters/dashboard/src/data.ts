// Sample data, shaped like the real thing: replace it with the person's own (or load it with
// atelier.storage, a connector or fetch) and the page keeps working.

export type OrderStatus = 'paid' | 'packing' | 'shipped' | 'refunded'

export interface Order {
  id: string
  customer: string
  channel: 'Shop' | 'Wholesale'
  status: OrderStatus
  date: string
  items: number
  total: number
}

const CUSTOMERS = ['Lena Vogel', 'Tomás Ruiz', 'Aiko Tanaka', 'Sam Okafor', 'Elise Martin', 'Noah Berg', 'Priya Nair', 'Jonas Weber', 'Chloé Dubois', 'Kofi Mensah', 'Marta Kowalska', 'Daniel Brooks', 'Ines Costa', 'Ravi Patel', 'Hanna Lind', 'Luca Romano', 'Corner Café', 'The Daily Grind', 'Fern & Co', 'Bluebird Deli']
const STATUSES: OrderStatus[] = ['shipped', 'shipped', 'paid', 'packing', 'shipped', 'shipped', 'paid', 'shipped', 'refunded', 'shipped', 'packing']

// A fixed list (no randomness), so every load and every test sees the same page.
export const ORDERS: Order[] = Array.from({ length: 46 }, (_, i) => {
  const customer = CUSTOMERS[(i * 7) % CUSTOMERS.length]!
  const wholesale = /Café|Grind|Co|Deli/.test(customer)
  const items = wholesale ? 6 + ((i * 5) % 18) : 1 + ((i * 3) % 4)
  const day = 10 - Math.floor(i / 4)
  return {
    id: `#${4120 - i}`,
    customer,
    channel: wholesale ? 'Wholesale' : 'Shop',
    status: i < 3 ? 'paid' : STATUSES[i % STATUSES.length]!,
    date: `2026-${day > 0 ? '12' : '11'}-${String(day > 0 ? day : 30 + day).padStart(2, '0')}`,
    items,
    total: Math.round(items * (wholesale ? 11.5 : 14.9 + (i % 3) * 2.5) * 100) / 100,
  }
})

/** Revenue per day for the last two weeks, by channel. */
export const DAILY = [
  { day: '27 Nov', shop: 640, wholesale: 0 },
  { day: '28 Nov', shop: 712, wholesale: 380 },
  { day: '29 Nov', shop: 1180, wholesale: 0 },
  { day: '30 Nov', shop: 1320, wholesale: 0 },
  { day: '1 Dec', shop: 590, wholesale: 420 },
  { day: '2 Dec', shop: 680, wholesale: 0 },
  { day: '3 Dec', shop: 734, wholesale: 0 },
  { day: '4 Dec', shop: 810, wholesale: 510 },
  { day: '5 Dec', shop: 902, wholesale: 0 },
  { day: '6 Dec', shop: 1410, wholesale: 0 },
  { day: '7 Dec', shop: 1296, wholesale: 0 },
  { day: '8 Dec', shop: 655, wholesale: 640 },
  { day: '9 Dec', shop: 760, wholesale: 0 },
  { day: '10 Dec', shop: 840, wholesale: 0 },
]

export const TOP_PRODUCTS = [
  { name: 'House blend, 1 kg', units: 128 },
  { name: 'Ethiopia Guji, 250 g', units: 96 },
  { name: 'Decaf Colombia, 250 g', units: 61 },
  { name: 'Espresso blend, 1 kg', units: 54 },
  { name: 'Gift box', units: 23 },
]

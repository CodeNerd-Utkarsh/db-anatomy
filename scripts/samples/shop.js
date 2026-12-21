// Shop: customers, products, orders and order lines. Good for aggregates and transactions.
// Document form: each order embeds its line items (with a copy of the product name and price).

/** @import { RelationalDatabase, DocumentDatabase } from '../../engine/types.js' */
import { CITIES, createRandom, emailFor, personName } from './random.js';

/** @type {[name: string, category: string, price: number][]} */
const PRODUCTS = [
  ['Notebook', 'Stationery', 3.5],
  ['Fountain pen', 'Stationery', 24],
  ['Pencil set', 'Stationery', 6.25],
  ['Desk lamp', 'Home', 39],
  ['Mug', 'Home', 9.5],
  ['Plant pot', 'Home', 12],
  ['Throw blanket', 'Home', 45],
  ['Headphones', 'Electronics', 79],
  ['USB cable', 'Electronics', 8],
  ['Power bank', 'Electronics', 29],
  ['Keyboard', 'Electronics', 59],
  ['Mouse', 'Electronics', 25],
  ['Webcam', 'Electronics', 49],
  ['Green tea', 'Grocery', 5.75],
  ['Coffee beans', 'Grocery', 14],
  ['Dark chocolate', 'Grocery', 3.25],
  ['Olive oil', 'Grocery', 11],
  ['Honey', 'Grocery', 7.5],
  ['Running socks', 'Clothing', 12],
  ['Rain jacket', 'Clothing', 89],
  ['Wool hat', 'Clothing', 19],
  ['Scarf', 'Clothing', 22],
  ['Board game', 'Toys', 34],
  ['Puzzle', 'Toys', 18],
  ['Yo-yo', 'Toys', 4.5],
  ['Kite', 'Toys', 27],
  ['Water bottle', 'Outdoor', 16],
  ['Backpack', 'Outdoor', 64],
  ['Tent', 'Outdoor', 149],
  ['Torch', 'Outdoor', 21],
];
const STATUSES = ['paid', 'paid', 'paid', 'shipped', 'shipped', 'delivered', 'cancelled'];

export function buildShop() {
  const random = createRandom(7);

  const customers = Array.from({ length: 40 }, (_, i) => {
    const name = personName(random);
    return {
      id: i + 1,
      name,
      email: emailFor(name, i + 1),
      city: random.pick(CITIES),
      signed_up: random.date('2022-01-01', '2026-06-30'),
    };
  });

  const products = PRODUCTS.map(([name, category, price], i) => ({
    id: i + 1,
    name,
    category,
    price,
    stock: random.int(0, 120),
  }));

  const orders = Array.from({ length: 100 }, (_, i) => ({
    id: i + 1,
    customer_id: random.pick(customers).id,
    ordered: random.date('2025-01-01', '2026-11-30'),
    status: random.pick(STATUSES),
  }));

  // 1–4 different products per order; unit_price is the price at the time of the order.
  const orderItems = orders.flatMap((order) =>
    random.sample(products, random.int(1, 4)).map((p) => ({
      order_id: order.id,
      product_id: p.id,
      qty: random.int(1, 5),
      unit_price: p.price,
    })),
  );

  /** @type {RelationalDatabase} */
  const relational = {
    name: 'shop',
    tables: [
      {
        name: 'customers',
        columns: [
          { name: 'id', type: 'INTEGER', pk: true },
          { name: 'name', type: 'TEXT', notNull: true },
          { name: 'email', type: 'TEXT', unique: true, notNull: true },
          { name: 'city', type: 'TEXT' },
          { name: 'signed_up', type: 'DATE', notNull: true },
        ],
        rows: customers,
      },
      {
        name: 'products',
        columns: [
          { name: 'id', type: 'INTEGER', pk: true },
          { name: 'name', type: 'TEXT', notNull: true },
          { name: 'category', type: 'TEXT' },
          { name: 'price', type: 'REAL', notNull: true },
          { name: 'stock', type: 'INTEGER', notNull: true, default: 0 },
        ],
        rows: products,
      },
      {
        name: 'orders',
        columns: [
          { name: 'id', type: 'INTEGER', pk: true },
          { name: 'customer_id', type: 'INTEGER', notNull: true, fk: { table: 'customers', column: 'id' } },
          { name: 'ordered', type: 'DATE', notNull: true },
          { name: 'status', type: 'TEXT', notNull: true, default: 'paid' },
        ],
        rows: orders,
      },
      {
        name: 'order_items',
        columns: [
          { name: 'order_id', type: 'INTEGER', pk: true, fk: { table: 'orders', column: 'id' } },
          { name: 'product_id', type: 'INTEGER', pk: true, fk: { table: 'products', column: 'id' } },
          { name: 'qty', type: 'INTEGER', notNull: true },
          { name: 'unit_price', type: 'REAL', notNull: true },
        ],
        rows: orderItems,
      },
    ],
    indexes: [
      { name: 'idx_orders_customer', table: 'orders', columns: ['customer_id'], unique: false },
      { name: 'idx_products_category', table: 'products', columns: ['category'], unique: false },
    ],
  };

  const productById = new Map(products.map((p) => [p.id, p]));

  /** @type {DocumentDatabase} */
  const document = {
    name: 'shop',
    collections: {
      customers: customers.map(({ id, city, ...rest }) => ({ _id: id, ...rest, address: { city } })),
      products: products.map(({ id, ...rest }) => ({ _id: id, ...rest })),
      orders: orders.map(({ id, ...rest }) => {
        const items = orderItems
          .filter((it) => it.order_id === id)
          .map(({ product_id, qty, unit_price }) => ({
            product_id,
            name: productById.get(product_id).name,
            qty,
            unit_price,
          }));
        const total = Math.round(items.reduce((sum, it) => sum + it.qty * it.unit_price, 0) * 100) / 100;
        return { _id: id, ...rest, items, total };
      }),
    },
    meta: {
      indexes: [
        { collection: 'orders', fields: ['customer_id'], unique: false },
        { collection: 'customers', fields: ['email'], unique: true },
      ],
      validators: {},
    },
  };

  return { relational, document };
}

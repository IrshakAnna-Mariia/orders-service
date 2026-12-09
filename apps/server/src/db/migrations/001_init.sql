-- Existing data owned by other modules (brief §6): customers and products.
-- Orders module tables are added in later migrations (see docs/planning/features/F00-foundation/T-003).

CREATE TABLE customers (
  id                      text PRIMARY KEY,
  name                    text NOT NULL,
  email                   text NOT NULL,
  delivery_country        text NOT NULL CHECK (delivery_country IN ('GB', 'IE')),
  order_currency          text NOT NULL CHECK (order_currency IN ('GBP', 'EUR')),
  completed_orders_count  integer NOT NULL DEFAULT 0 CHECK (completed_orders_count >= 0),
  abandoned_orders_count  integer NOT NULL DEFAULT 0 CHECK (abandoned_orders_count >= 0)
);
CREATE UNIQUE INDEX customers_email_lower_uq ON customers (lower(email));

-- Coupons normalised out of the customer document (one row per coupon).
CREATE TABLE discount_coupons (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id          text NOT NULL REFERENCES customers(id),
  code                 text NOT NULL,
  expired              boolean NOT NULL DEFAULT false,
  discount_percentage  numeric(5,2) NOT NULL,
  category             text NULL CHECK (category IN ('furniture', 'electronics'))
);
CREATE UNIQUE INDEX discount_coupons_customer_code_uq ON discount_coupons (customer_id, lower(code));

CREATE TABLE products (
  id                               text PRIMARY KEY,
  name                             text NOT NULL,
  short_description                text NOT NULL DEFAULT '',
  in_stock                         integer NOT NULL,
  allow_selling_when_out_of_stock  boolean NOT NULL DEFAULT false,
  category                         text NULL CHECK (category IN ('furniture', 'electronics')),
  price_gbp_minor                  integer NULL CHECK (price_gbp_minor >= 0),
  price_eur_minor                  integer NULL CHECK (price_eur_minor >= 0)
);

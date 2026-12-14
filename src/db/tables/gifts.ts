// Gift options (src/lib/gifts, docs/gifts.md): per market, whether checkout offers "This is a gift" (with a
// message and a gift receipt) and gift wrap at what price. Off by default: a market without a row, or with
// `enabled` false, offers nothing, exactly as before.
import { sql } from "drizzle-orm";
import { boolean, char, check, integer, pgTable, timestamp } from "drizzle-orm/pg-core";
import { markets } from "./catalog";

const tz = { withTimezone: true } as const;

export const giftSettings = pgTable(
  "gift_settings",
  {
    /** Market key (markets.code). */
    market: char("market", { length: 2 })
      .primaryKey()
      .references(() => markets.code),
    /** Offer "This is a gift" at checkout: a message, a gift receipt. */
    enabled: boolean("enabled").notNull().default(false),
    /**
     * Gift wrap, in minor units of the market's currency (0: free). Null: no gift wrap. Taxed at the market's
     * standard rate, like delivery.
     */
    wrapMinor: integer("wrap_minor"),
    updatedAt: timestamp("updated_at", tz).notNull().defaultNow(),
  },
  (t) => [check("gift_settings_wrap_nonnegative", sql`${t.wrapMinor} IS NULL OR ${t.wrapMinor} >= 0`)],
);

import 'server-only'

import type { CryptoCurrency } from '@/lib/server/payments/nowpayments'

export type ServerCheckoutCapabilities = {
  checkoutEnabled: boolean
  starsEnabled: boolean
  cryptoEnabled: boolean
  cryptoCurrencies: CryptoCurrency[]
}

const PAYOUT_ENV_MAP: Array<{ currency: CryptoCurrency; envKey: string }> = [
  { currency: 'USDT-TRC20', envKey: 'CRYPTO_PAYOUT_ADDRESS_USDT_TRC20' },
  { currency: 'USDC-ERC20', envKey: 'CRYPTO_PAYOUT_ADDRESS_USDC_ERC20' },
  { currency: 'ETH', envKey: 'CRYPTO_PAYOUT_ADDRESS_ETH' },
]

export function getCheckoutCapabilities(
  env: Record<string, string | undefined> = process.env,
): ServerCheckoutCapabilities {
  const starsEnabled = Boolean(env.TELEGRAM_BOT_TOKEN?.trim() && env.TELEGRAM_WEBHOOK_SECRET?.trim())

  const nowpaymentsConfigured = Boolean(
    env.NOWPAYMENTS_API_KEY?.trim() && env.NOWPAYMENTS_IPN_SECRET?.trim(),
  )
  const cryptoCurrencies: CryptoCurrency[] = nowpaymentsConfigured
    ? PAYOUT_ENV_MAP.filter(({ envKey }) => Boolean(env[envKey]?.trim())).map(({ currency }) => currency)
    : []
  const cryptoEnabled = cryptoCurrencies.length > 0

  return {
    checkoutEnabled: starsEnabled || cryptoEnabled,
    starsEnabled,
    cryptoEnabled,
    cryptoCurrencies,
  }
}

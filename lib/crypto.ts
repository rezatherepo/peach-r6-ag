// Prototype placeholder deposit constants; production reads CRYPTO_PAYOUT_ADDRESS_* server-side.
export const CRYPTO_COINS = [
  { id: 'USDT-TRC20', label: 'USDT · TRC-20 (Tron)', network: 'Tron (TRC-20)', address: 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE' },
  { id: 'USDC-ERC20', label: 'USDC · ERC-20 (Ethereum)', network: 'Ethereum (ERC-20)', address: '0x71C7656EC7ab88b098defB751B7401B5f6d8976F' },
  { id: 'ETH', label: 'ETH · Ethereum', network: 'Ethereum Mainnet', address: '0x8626f6940E2eb28930eFb4CeF49B2d1F2C9C1199' },
] as const

export type CryptoCoinId = (typeof CRYPTO_COINS)[number]['id']

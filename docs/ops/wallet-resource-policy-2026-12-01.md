# Wallet resource policy (work in progress)

For user-initiated wallet actions, use the wallet's own sufficient Energy and Bandwidth first. When either resource is short, obtain a priced TronixRent order and send the user's approved TRX rental payment to the configured operator hot wallet. The broker fulfills exactly the required resources, allowing the provider's documented minimum package. A pending or paid order is resumed, never replaced with another payment.

Only a genuine transport/server outage before any rental payment may offer a direct network-burn fallback. The fallback must display the estimated TRX burn and require separate user confirmation. HTTP 4xx, no route/provider inventory, an invalid quote, an expired quote, a failed delivery after payment, and an unresolved payment are not outages and must not trigger fallback. If the burn estimate or available TRX is uncertain, block sending.

Keep the broker's public rental site and customer-funded orders unchanged. Server-initiated airdrop/ambassador payouts have no user payment to collect and remain separately fronted by the operator. iOS external SUN.io handoff is not a wallet-signed swap.

Verification: per-operation resource estimates; payment recipient and exact amount; one payment/order across retry/restart; resource delivery before final broadcast; no direct burn while rental is available or pending; explicit burn only on genuine outage; no publication before device QA.

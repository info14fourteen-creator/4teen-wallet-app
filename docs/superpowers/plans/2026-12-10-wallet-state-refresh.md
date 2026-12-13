# Wallet state refresh — first migration

TRON remains the authority for confirmed transfers and balances. The pending
operation journal is separate: a signed or submitted transaction must not be
presented as confirmed, and a network timeout must not make a balance zero.

1. Publish one last-known portfolio snapshot per chain address. Subscribe the
   wallet card/assets and the persistent footer directly to this publication.
2. On a receipt or deposit, refresh the affected balance and (if displayed) its
   history independently. Do not clear existing rows, rebuild the pager, or
   fetch every wallet as a side effect of one transaction.
3. Ignore late responses from a previous wallet selection. Keep user preferences,
   pending spends, and notification delivery independent of chain reads.
4. Regress wallet switching, failed refresh, and concurrent readers without
   broadcasting or using real funds. Check other screens for consumers that
   still need migration before calling this an app-wide state store.

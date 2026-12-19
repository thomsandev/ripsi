# Ripsi Legal & Compliance Checklist (For Counsel Review)

> **Disclaimer:** This checklist is an operational planning aid, not legal advice. Have qualified crypto/securities counsel review all items before Mainnet or token launch.

## 1. Entity & Jurisdiction Comparison (To Discuss with Counsel)
| Structure | Common Jurisdictions | Typical Use Case |
|---|---|---|
| **Foundation / Ownerless** | Cayman Foundation, Panama Foundation, Swiss Verein | Protocol governance, grants, treasury stewardship |
| **DevCo / Labs Entity** | BVI, Singapore, Delaware/Wyoming LLC | Employing engineers, signing RPC/audit contracts, operating frontend |

## 2. Required Public Legal Documents (Before Mainnet UI Launch)
- [ ] **Terms of Service:** Non-custodial software interface disclaimer, no fiduciary duty, assumption of smart-contract/slippage/impermanent-loss risk, binding arbitration/governing law.
- [ ] **Privacy Policy:** Minimal telemetry disclosure (RPC requests, local `localStorage` watchlist `ripsi-watchlist-v1`, no PII/KYC collection).
- [ ] **Risk Disclosure Banner:** Explicit warning on `juice_lock` Tier 5 (`Forever`) irreversibility, Band price-divergence risk, and constant-product IL.
- [ ] **Open-Source License:** Add `LICENSE` (MIT / Apache-2.0) at repo root.

## 3. Compliance & Sanctions Controls
- [ ] Evaluate geo-blocking / OFAC screening requirements for the hosted frontend (`@ripsi/web`) with counsel.
- [ ] Ensure marketing copy avoids guaranteed APY/ROI claims ("projected fees at sample volume" only).
- [ ] If launching `$RIPSI` later, obtain formal Howey / MiCA legal memo prior to any token generation event.

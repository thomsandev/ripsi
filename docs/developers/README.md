# Ripsi developer documentation

This documentation is for developers who integrate with Ripsi, run its services, or deploy its programs. People who use the app should read the [user guide](../user-guide/README.md) instead.

Ripsi is five Anchor 0.30.1 programs on Solana and three TypeScript packages that read and drive them. The source is at [github.com/thomsandev/ripsi](https://github.com/thomsandev/ripsi).

| Component | Location | Live beta deployment |
|---|---|---|
| Programs | `programs/` | Solana devnet, see [Program addresses](program-addresses.md) |
| Web app | `apps/web` | [ripsi.vercel.app](https://ripsi.vercel.app) |
| API and indexer | `services/api` | [ripsi-api.onrender.com](https://ripsi-api.onrender.com/v1/health) |
| Keeper | `services/keeper` | Not hosted during the beta |
| SDK | `packages/sdk` | Workspace package `@ripsi/sdk` |

{% hint style="warning" %}
The programs have not had an external audit. Program upgrade authority and config admin are held by one wallet during the beta.
{% endhint %}

## How this documentation is organised

The documentation has three kinds of page:

* Explanation pages describe how the parts fit together and why.
* How-to guides give the steps for one task.
* Reference pages list instructions, accounts, endpoints, parameters and error codes.

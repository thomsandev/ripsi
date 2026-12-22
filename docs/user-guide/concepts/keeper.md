# The keeper runs Band and DCA for you

The **keeper** is a program that Ripsi runs on a server. Every few seconds it checks all Band positions and DCA plans, and it sends the transactions that are due. Without the keeper, Band positions do not move and DCA plans do not trade.

## The keeper cannot take your funds

The Ripsi programs limit what the keeper can do. The keeper can only send tokens to your wallet or back into your position. It must stay within the max cost and slippage you set. It receives only the fixed fee for each action, from the budget you paid in advance.

If the keeper stops, your funds stay safe. You can still withdraw from Band and cancel DCA plans yourself.

{% hint style="warning" %}
During the beta, the keeper does not run all the time. If your plan or position does not act, the keeper is probably offline. Tell the team, or cancel and withdraw.
{% endhint %}

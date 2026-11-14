# X post for the Takara AI demo video

Attach `video/takara-demo-final.mp4` to the first post. Post publicly from the founder's own X account. Publish the repo (public before 14 Nov 23:59 UTC) and this post first, then send the submission form. (Contract line 222)

## (a) Single post, 278 characters

URLs count as 23 characters each on X. Count: 278 of 280.

```
Your AI agent pays an invoice with swapped bank details.

Built at NEAR HACKATHON: Takara AI reserves payroll money and freezes changed payees until a human signs. @NEARProtocol #NEARHackathon

https://takara-ai.vercel.app/app
https://github.com/growthmindsetgg/takara-ai

Would you let an AI pay your bills?
```

Optional amplification, as a reply to your own post: `@NearBuilders @NearLegion`.

## (b) Optional thread, 4 posts

Attach the video to post 1 only. Each post is under 280 characters (URLs counted as 23).

**1/**
```
Your AI agent pays a fake invoice that quietly changed the bank details. Payroll money gone.

We built Takara AI at NEAR HACKATHON so that can't happen. @NEARProtocol #NEARHackathon
```

**2/**
```
You own the treasury. The agent, Banto, can only act inside rules you sign. It can't rewrite them or withdraw outside them, even with its own key. Bills you accept are set aside first, so payroll is never spent twice.
```

**3/**
```
A changed payout account freezes the payment until a Signer approves it and a 24-hour cooling-off passes. Reserves, rules and your vendor list stay sealed in a TEE. Payouts are real USDC on NEAR mainnet, kept small on purpose.
```

**4/**
```
App: https://takara-ai.vercel.app/app
Code: https://github.com/growthmindsetgg/takara-ai

Would you let an AI pay your bills if it could never take the money?
```

## How to post

1. Open X, start a new post, paste version (a) (or post 1 of the thread).
2. Attach `video/takara-demo-final.mp4` to that first post. Check it plays on your phone first.
3. Confirm the post is public and shows both links and both tags.
4. Copy the post URL into the submission form.

## Kept out on purpose

- No "compliance screening" and no "anonymous": Takara AI is confidential, not anonymous, and no screening provider is integrated. (Contract 191, 195)
- No "no tokens move" and no "settles confidentially": settled payouts are real USDC transfers whose amount and payee are public when paid. (Contract 224-260)
- The testnet-only claims (ten security tests) are not in the post; the mainnet part is described only as small real USDC payouts.
- "Can't withdraw outside them, even with its own key" is test 8's result (agent key refused for an out-of-policy withdrawal and a policy rewrite). The amendment keeps it: a stolen agent key can only pay the verified payee the exact authorized amount. (Contract 167, 233)

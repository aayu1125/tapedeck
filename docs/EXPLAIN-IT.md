# Explain Tapedeck like an interviewer is asking

Short answers in simple words. Say them in your own style.

**1. What is Tapedeck?**
A tool for people who build AI agents. It records what the agent did, turns a bad run into a test, and breaks the agent's tools on purpose to see if it survives.

**2. What problem does it solve?**
Agents work in a demo and fail in real life because tools time out or return bad data. Normal tests only check the happy path.

**3. What is a "tape"?**
The saved list of tool calls and their results from a real run. Replaying the tape gives the same results without calling the real tools.

**4. What is chaos replay?**
We take the tape and spoil one tool result at a time: make it empty, wrong, slow, a timeout or an HTTP 500. Then we run the agent and see if it crashes, loops or gives no answer.

**5. How is the score made?**
Tests passing 50%, survives broken tools 30%, same answer on repeat 10%, within budget 10%. If a part was not measured, the others are scaled up.

**6. Why SQLite?**
One file, no setup, and fast enough: about 55,000 spans per second in my test. A Postgres adapter is on the roadmap.

**7. Isn't this already done by Langfuse or LangSmith?**
Those are bigger tracing platforms. I did not copy them. Tapedeck is small, runs offline, and focuses on breaking tools on purpose and one reliability number for CI. I say this honestly in the README.

**8. How do you keep secrets safe?**
The SDK removes emails, keys, bearer tokens and card numbers before sending. The API key is stored as a hash. Passwords use scrypt.

**9. What was a bug you found?**
Token counts were shown as "[REDACTED]" because the word "token" looked like a secret. I fixed it so counts stay visible and added a test.

**10. What happens if the Tapedeck server is down?**
The agent keeps working. The SDK never throws into your code; it drops runs and counts them.

**11. What is a "CassetteMiss"?**
During replay, the agent asked for a tool call that is not on the tape. We cannot know the answer, so we mark it "unverifiable" and do not blame the agent.

**12. How does it find loops?**
If the same tool is called with the same arguments 3 or more times, it is flagged.

**13. How do you test it?**
69 automated tests, including one end-to-end test: SDK sends a run, I save it as a case, the CLI pulls it and replays it.

**14. What would you do next?**
Python SDK, Postgres, and publish to npm. Also fork a run from any step to try a fix.

**15. What did you learn?**
Designing a tool so it is honest about what it can and cannot prove, for example "unverifiable" instead of guessing.

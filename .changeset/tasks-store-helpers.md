---
'@modelcontextprotocol/server': minor
---

`@modelcontextprotocol/server/ext/tasks` exports `assertValidInputResponse` and `findUncoveredInputRequest`, the checks the `TaskStore` contract asks of every store: a `tasks/update` answer must be a valid result for the request it answers, and a task may only request input the creating request's client capabilities cover. `InMemoryTaskStore` now uses them; its behavior is unchanged. Experimental, like the rest of the subpath.

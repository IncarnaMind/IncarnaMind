# The README film recorder

`e2e/demo/agentFilm.demo.ts` and `e2e/demo/meetingFilm.demo.ts` record the two parts of the README
film, in English (`DEMO_LANGUAGE=en`) and Simplified Chinese (`DEMO_LANGUAGE=zh-CN`).

Every test Document written by `agentDocuments.ts` is invented for the recording and never
committed: no company, person, figure or publisher's text is real. `e2e/demoScenes.spec.ts` runs
both rehearsals end to end on CI with the scripted stand-in (`rehearse: true`) so the recorder
stays working as screens evolve.

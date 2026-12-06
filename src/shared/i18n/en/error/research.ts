export const messages = {
  "error.research.change": "Say what to change in the plan in at most {max} characters.",
  "error.research.model": "Choose a model to research with.",
  "error.research.notFound": "That Research Task doesn’t exist.",
  "error.research.plan": "Research needs a topic and a plan.",
  "error.research.plan.noSteps": "The model sent no steps.",
  "error.research.plan.thoughtOnly":
    "The model used its whole reply thinking and sent no steps. Write the steps yourself, or choose another model.",
  "error.research.sources": "Research needs the web, the Library or both.",
  "error.research.step": "Each step of a plan is text of at most {max} characters.",
  "error.research.steps": "A plan has 1 to {max} steps.",
  "error.research.target": "Research writes into a note, or a new one.",
  "error.research.topic": "Research needs a topic of at most {max} characters.",
} as const satisfies Record<string, string>;

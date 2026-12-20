import { z } from "zod";

const optionSchema = z.enum(["A", "B", "C", "D"]);

export const questionsSchema = z.array(
  z.object({
    correctOptions: z.array(optionSchema).max(4),
    dropped: z.boolean().default(false),
  }).refine(
    (question) =>
      question.dropped ||
      question.correctOptions.length > 0,
    "Correct answer required"
  )
).length(150);

const answersSchema = z.array(
  optionSchema.nullable()
).length(150);

export function calculateScore(
  answerData: unknown,
  keyData: unknown
) {
  const answers = answersSchema.parse(answerData);
  const questions = questionsSchema.parse(keyData);

  let rawQuarterPoints = 0;

  let correctCount = 0;
  let wrongCount = 0;
  let blankCount = 0;
  let droppedCount = 0;

  const details = questions.map((question, index) => {
    const answer = answers[index];

    let quarterPoints = 0;
    let outcome: string;

    if (question.dropped) {
      quarterPoints = 4;
      outcome = "DROPPED";
      droppedCount++;
    } else if (answer === null) {
      outcome = "BLANK";
      blankCount++;
    } else if (
      question.correctOptions.includes(answer)
    ) {
      quarterPoints = 4;
      outcome = "CORRECT";
      correctCount++;
    } else {
      quarterPoints = -1;
      outcome = "WRONG";
      wrongCount++;
    }

    rawQuarterPoints += quarterPoints;

    return {
      questionNumber: index + 1,
      selectedAnswer: answer,
      correctOptions: question.correctOptions,
      outcome,
      quarterPoints,
    };
  });

  return {
    rawQuarterPoints,
    correctCount,
    wrongCount,
    blankCount,
    droppedCount,
    details,
  };
}
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import type { Answer, SampleQuestion, SampleQuiz } from '../../../../shared/contract.ts';
import { isApiError } from '../../api/client.ts';
import { api } from '../../api/index.ts';
import { Icon } from '../../components/Icon.tsx';
import { RichText } from '../../components/RichText.tsx';
import { EmptyState, ErrorState, Skeleton } from '../../components/States.tsx';
import { formatPercent, plural } from '../../lib/format.ts';
import { useAsync } from '../../lib/useAsync.ts';
import { INDEPENDENT, useTitle } from '../../lib/useTitle.ts';
import { useAuth } from '../auth/AuthProvider.tsx';
import { authPath } from '../auth/paths.ts';
import { ScenarioContext } from '../exam/CaseStudy.tsx';
import { ChoiceQuestion } from '../questions/Choice.tsx';
import { Explanation } from '../result/Explanation.tsx';
import { isCorrect, needed } from './grade.ts';
import { samplePath } from './paths.ts';

export function SamplePage() {
  const { code = '' } = useParams();
  const examCode = code.toUpperCase();
  const { data, error, loading, reload } = useAsync((signal) => api.sample(examCode, signal), examCode);
  const loaded = data?.examCode.toUpperCase() === examCode ? data : undefined;
  const quiz = loaded?.questions.length ? loaded : undefined;
  const missing = !quiz && !loading && (loaded !== undefined || isApiError(error, 'NOT_FOUND'));
  useTitle(missing ? 'Page not found' : `Free ${examCode} sample questions`, {
    description:
      quiz &&
      `${plural(quiz.questions.length, `free ${examCode} sample question`)} with answers and explanations, for ${quiz.title}. ${INDEPENDENT}`,
    path: missing ? undefined : samplePath(examCode),
  });

  return (
    <div className="page sample">
      {quiz ? (
        <>
          <header className="page-head">
            <h1>{quiz.examCode} sample questions</h1>
            <p>{quiz.title}. Free to try: no account, no timer, and nothing is saved.</p>
            <p className="breadcrumb">
              <Link to={`/certifications/${encodeURIComponent(quiz.examCode)}`}>About {quiz.examCode}</Link>
            </p>
          </header>
          <Quiz key={quiz.examCode} quiz={quiz} />
        </>
      ) : loading ? (
        <Skeleton label="Loading sample questions" />
      ) : missing ? (
        <EmptyState
          title="No free sample here"
          action={
            <Link to="/certifications" className="button button-primary">
              Browse exams
            </Link>
          }
        >
          There are no sample questions for the code {code}.
        </EmptyState>
      ) : (
        <ErrorState error={error} onRetry={reload} />
      )}
    </div>
  );
}

/** The answers live here and nowhere else: leaving the page forgets them. */
function Quiz({ quiz }: { quiz: SampleQuiz }) {
  const { questions } = quiz;
  const [answers, setAnswers] = useState<(Answer | null)[]>([]);
  const [index, setIndex] = useState(0);
  const [checked, setChecked] = useState(false);
  const [done, setDone] = useState(false);
  const [incomplete, setIncomplete] = useState(false);

  /** Where the person is taken after a step: the verdict, the next question or the score. */
  const spot = useRef<HTMLHeadingElement>(null);
  const move = useRef(false);
  useEffect(() => {
    if (!move.current) return;
    move.current = false;
    spot.current?.focus({ preventScroll: true });
    spot.current?.scrollIntoView?.({ block: 'nearest' });
  }, [index, checked, done]);

  const question = questions[index]!;
  const answer = answers[index] ?? null;
  const last = index === questions.length - 1;

  const change = (next: Answer | null) => {
    setIncomplete(false);
    setAnswers((current) => {
      const copy = [...current];
      copy[index] = next;
      return copy;
    });
  };

  const check = (event: FormEvent) => {
    event.preventDefault();
    if (answer?.type !== 'choice' || answer.optionIds.length < needed(question)) return setIncomplete(true);
    move.current = true;
    setChecked(true);
  };

  const next = () => {
    move.current = true;
    setChecked(false);
    if (last) setDone(true);
    else setIndex(index + 1);
  };

  const again = () => {
    move.current = true;
    setAnswers([]);
    setIndex(0);
    setDone(false);
  };

  if (done) return <Score quiz={quiz} answers={answers} heading={spot} onAgain={again} />;

  const group = quiz.groups.find((g) => g.id === question.groupId);
  const right = isCorrect(question, answer);

  return (
    <section className="sample-card card" aria-labelledby="sample-question">
      <div className="sample-progress">
        {/* Focused on arriving at a question after the first. */}
        <h2 id="sample-question" tabIndex={-1} ref={checked ? undefined : spot}>
          Question {index + 1} of {questions.length}
        </h2>
        <progress max={questions.length} value={index + (checked ? 1 : 0)} aria-label="Questions answered" />
      </div>
      {group && <ScenarioContext group={group} />}
      <QuestionText question={question} />

      {checked ? (
        <div className="sample-feedback">
          <h3 className={`verdict ${right ? 'is-pass' : 'is-fail'}`} tabIndex={-1} ref={spot}>
            <Icon name={right ? 'check' : 'cross'} />
            {right ? 'Correct' : 'Incorrect'}
          </h3>
          {!right && question.type === 'multiple' && (
            <p className="fine">The point needs every correct answer and no other.</p>
          )}
          <Answered question={question} answer={answer} />
          <Explanation explanation={question.explanation} references={question.references} />
          <button type="button" className="button button-primary button-large" onClick={next}>
            {last ? 'See your score' : 'Next question'}
            <Icon name="arrow" size={20} />
          </button>
        </div>
      ) : (
        <form className="sample-form" onSubmit={check} noValidate>
          <ChoiceQuestion key={question.id} question={question} answer={answer} onChange={change} />
          {incomplete && (
            <p role="alert" className="sample-incomplete">
              {needed(question) > 1 ? `Choose ${plural(needed(question), 'answer')} first.` : 'Choose an answer first.'}
            </p>
          )}
          <button type="submit" className="button button-primary button-large">
            Check answer
          </button>
        </form>
      )}
    </section>
  );
}

function QuestionText({ question }: { question: SampleQuestion }) {
  return (
    <>
      <p className="fine">
        {question.domainName}. {question.topic}
      </p>
      <p className="stem">
        <RichText text={question.stem} />
      </p>
    </>
  );
}

/** The options marked right and wrong, in words and icons as well as colour. */
function Answered({ question, answer }: { question: SampleQuestion; answer: Answer | null }) {
  return (
    <ChoiceQuestion
      question={question}
      answer={answer}
      onChange={() => {}}
      review={{ key: question.key, optionNotes: question.optionNotes }}
    />
  );
}

function Score({ quiz, answers, heading, onAgain }: {
  quiz: SampleQuiz;
  answers: (Answer | null)[];
  heading: React.Ref<HTMLHeadingElement>;
  onAgain: () => void;
}) {
  const { user } = useAuth();
  const { examCode, questions, groups } = quiz;
  const marks = questions.map((question, i) => isCorrect(question, answers[i] ?? null));
  const correct = marks.filter(Boolean).length;
  const certification = `/certifications/${encodeURIComponent(examCode)}`;

  return (
    <>
      <section className="sample-card card" aria-labelledby="sample-score">
        <h2 id="sample-score" tabIndex={-1} ref={heading}>
          You got {correct} of {questions.length} right
        </h2>
        <p className="score-value">{formatPercent(Math.round((correct / questions.length) * 100))}</p>
        <p className="fine">This is a short sample. It does not predict a result on Microsoft’s exam.</p>
        {user ? (
          <div className="sample-actions">
            <Link to={certification} className="button button-primary button-large">
              Set up practice
            </Link>
          </div>
        ) : (
          <>
            <p>Create a free account to practice all the {examCode} questions and keep your scores.</p>
            <div className="sample-actions">
              <Link to={authPath('/signup', certification)} className="button button-primary button-large">
                Create a free account
              </Link>
              <Link to={authPath('/login', certification)} className="button button-large">
                Sign in
              </Link>
            </div>
          </>
        )}
        <button type="button" className="text-button" onClick={onAgain}>
          Try the sample again
        </button>
      </section>

      <section className="sample-card card" aria-labelledby="sample-review">
        <h2 id="sample-review">Your answers</h2>
        <ol className="sample-review">
          {questions.map((question, i) => {
            const group = groups.find((g) => g.id === question.groupId);
            return (
              <li key={question.id}>
                <details>
                  <summary>
                    <span className={`tag ${marks[i] ? 'tag-correct' : 'tag-incorrect'}`}>
                      <Icon name={marks[i] ? 'check' : 'cross'} size={14} />
                      {marks[i] ? 'Correct' : 'Incorrect'}
                    </span>{' '}
                    Question {i + 1}: {question.topic}
                  </summary>
                  <div className="sample-detail">
                    {group && <ScenarioContext group={group} repeated />}
                    <p className="stem">
                      <RichText text={question.stem} />
                    </p>
                    <Answered question={question} answer={answers[i] ?? null} />
                    <Explanation explanation={question.explanation} references={question.references} />
                  </div>
                </details>
              </li>
            );
          })}
        </ol>
      </section>
    </>
  );
}

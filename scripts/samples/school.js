// School: students, courses and enrollments (many-to-many with extra data: term and grade).
// Document form: each student embeds their enrollments; courses stay a separate collection.

/** @import { RelationalDatabase, DocumentDatabase } from '../../engine/types.js' */
import { createRandom, emailFor, personName } from './random.js';

const SUBJECTS = [
  ['MATH', 'Mathematics'],
  ['PHYS', 'Physics'],
  ['CHEM', 'Chemistry'],
  ['BIOL', 'Biology'],
  ['HIST', 'History'],
  ['GEOG', 'Geography'],
  ['LITR', 'Literature'],
  ['ARTS', 'Art'],
  ['MUSC', 'Music'],
  ['COMP', 'Computing'],
];
const TERMS = ['2025-autumn', '2026-spring', '2026-autumn'];

export function buildSchool() {
  const random = createRandom(11);

  // Two levels of each subject, e.g. MATH101 and MATH201: 20 courses.
  const courses = SUBJECTS.flatMap(([code, title], s) =>
    [1, 2].map((level) => ({
      id: s * 2 + level,
      code: `${code}${level}01`,
      title: `${title} ${level === 1 ? 'I' : 'II'}`,
      credits: level === 1 ? 10 : 15,
      teacher: personName(random),
    })),
  );

  const students = Array.from({ length: 50 }, (_, i) => {
    const name = personName(random);
    return {
      id: i + 1,
      name,
      email: emailFor(name, i + 1),
      year_group: random.int(10, 13),
      enrolled: random.date('2022-09-01', '2025-09-01'),
    };
  });

  const enrollments = students.flatMap((student) =>
    random.sample(courses, random.int(2, 6)).map((course) => ({
      student_id: student.id,
      course_id: course.id,
      term: random.pick(TERMS),
      grade: random.chance(0.85) ? random.int(35, 100) : null, // null = not graded yet
    })),
  );

  /** @type {RelationalDatabase} */
  const relational = {
    name: 'school',
    tables: [
      {
        name: 'students',
        columns: [
          { name: 'id', type: 'INTEGER', pk: true },
          { name: 'name', type: 'TEXT', notNull: true },
          { name: 'email', type: 'TEXT', unique: true, notNull: true },
          { name: 'year_group', type: 'INTEGER' },
          { name: 'enrolled', type: 'DATE', notNull: true },
        ],
        rows: students,
      },
      {
        name: 'courses',
        columns: [
          { name: 'id', type: 'INTEGER', pk: true },
          { name: 'code', type: 'TEXT', unique: true, notNull: true },
          { name: 'title', type: 'TEXT', notNull: true },
          { name: 'credits', type: 'INTEGER', notNull: true },
          { name: 'teacher', type: 'TEXT' },
        ],
        rows: courses,
      },
      {
        name: 'enrollments',
        columns: [
          { name: 'student_id', type: 'INTEGER', pk: true, fk: { table: 'students', column: 'id' } },
          { name: 'course_id', type: 'INTEGER', pk: true, fk: { table: 'courses', column: 'id' } },
          { name: 'term', type: 'TEXT', notNull: true },
          { name: 'grade', type: 'INTEGER' },
        ],
        rows: enrollments,
      },
    ],
    indexes: [
      { name: 'idx_enrollments_course', table: 'enrollments', columns: ['course_id'], unique: false },
    ],
  };

  const courseById = new Map(courses.map((c) => [c.id, c]));

  /** @type {DocumentDatabase} */
  const document = {
    name: 'school',
    collections: {
      courses: courses.map(({ id, ...rest }) => ({ _id: id, ...rest })),
      students: students.map(({ id, ...rest }) => ({
        _id: id,
        ...rest,
        enrollments: enrollments
          .filter((e) => e.student_id === id)
          .map(({ course_id, term, grade }) => ({
            course_id,
            code: courseById.get(course_id).code,
            term,
            grade,
          })),
      })),
    },
    meta: {
      indexes: [{ collection: 'students', fields: ['enrollments.course_id'], unique: false }],
      validators: {},
    },
  };

  return { relational, document };
}

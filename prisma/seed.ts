import { PrismaClient, Role, BlockType, ExamQuestionType } from "@prisma/client";
import bcrypt from "bcryptjs";

const prisma = new PrismaClient();

async function main() {
  await prisma.notification.deleteMany();
  await prisma.examAnswer.deleteMany();
  await prisma.examAttempt.deleteMany();
  await prisma.examOption.deleteMany();
  await prisma.examQuestion.deleteMany();
  await prisma.exam.deleteMany();
  await prisma.quizAttempt.deleteMany();
  await prisma.quizOption.deleteMany();
  await prisma.quizQuestion.deleteMany();
  await prisma.quiz.deleteMany();
  await prisma.lessonProgress.deleteMany();
  await prisma.lessonBlock.deleteMany();
  await prisma.lesson.deleteMany();
  await prisma.module.deleteMany();
  await prisma.enrollment.deleteMany();
  await prisma.calendarEvent.deleteMany();
  await prisma.message.deleteMany();
  await prisma.conversationMember.deleteMany();
  await prisma.conversation.deleteMany();
  await prisma.communityReply.deleteMany();
  await prisma.communityPost.deleteMany();
  await prisma.course.deleteMany();
  await prisma.user.deleteMany();
  await prisma.level.deleteMany();

  const passwordHash = await bcrypt.hash("password123", 10);

  const firstNames = [
    "أحمد", "محمد", "محمود", "علي", "حسن", "يوسف", "كريم", "عمر", "إبراهيم", "خالد",
    "سارة", "نور", "مريم", "فاطمة", "هدى", "ياسمين", "دينا", "رنيم", "لينا", "منى",
    "تامر", "هاني", "وليد", "سامي", "باسم", "رامي", "فادي", "نادر", "زياد", "آدم",
  ];
  const lastNames = [
    "محمود", "علي", "حسن", "إبراهيم", "عبدالله", "سيد", "فهمي", "كامل", "رضا", "عادل",
    "الشريف", "نجيب", "فتحي", "سامي", "منصور", "حسين", "جمال", "صالح", "يوسف", "أنور",
  ];

  function studentName(i: number) {
    const first = firstNames[i % firstNames.length];
    const last = lastNames[Math.floor(i / firstNames.length) % lastNames.length];
    return `${first} ${last}`;
  }

  const instructor = await prisma.user.create({
    data: {
      name: "محمد السيد",
      email: "mohamedelsayed@gmail.com",
      passwordHash,
      role: Role.INSTRUCTOR,
      approved: true,
      bio: "معلّم فيزياء حاصل على ماجستير في الفيزياء التطبيقية، متخصص في الميكانيكا والكهرباء.",
      image: "https://i.pravatar.cc/150?u=mohamedelsayed",
    },
  });

  const levels = await Promise.all([
    prisma.level.create({
      data: {
        name: "مبتدئ",
        description: "للطلاب الجدد الذين يبدأون أساسيات الفيزياء.",
        order: 0,
        createdById: instructor.id,
      },
    }),
    prisma.level.create({
      data: {
        name: "متوسط",
        description: "للطلاب الذين لديهم أساس ويحتاجون تعمقاً أكبر.",
        order: 1,
        createdById: instructor.id,
      },
    }),
    prisma.level.create({
      data: {
        name: "متقدم",
        description: "للطلاب المستعدين لمسائل وتطبيقات أكثر تقدماً.",
        order: 2,
        createdById: instructor.id,
      },
    }),
  ]);

  const instructor2 = await prisma.user.create({
    data: {
      name: "معلّم تجريبي",
      email: "instructor@lms.dev",
      passwordHash,
      role: Role.INSTRUCTOR,
      approved: true,
      bio: "حساب معلّم تجريبي للمنصة.",
      image: "https://i.pravatar.cc/150?u=instructor",
    },
  });

  const student = await prisma.user.create({
    data: {
      name: "أحمد محمود",
      email: "student@lms.dev",
      phone: "01000000001",
      passwordHash,
      role: Role.STUDENT,
      approved: true,
      levelId: levels[0].id,
      image: "https://i.pravatar.cc/150?u=student",
    },
  });

  const student2 = await prisma.user.create({
    data: {
      name: "سارة علي",
      email: "student2@lms.dev",
      phone: "01000000002",
      passwordHash,
      role: Role.STUDENT,
      approved: true,
      levelId: levels[1].id,
      image: "https://i.pravatar.cc/150?u=student2",
    },
  });

  // 98 more students → 100 total, spread across the 3 levels
  const bulkStudents = Array.from({ length: 98 }, (_, i) => {
    const n = i + 3; // phones/emails start after the two demos
    return {
      name: studentName(i),
      email: `student${String(n).padStart(3, "0")}@lms.dev`,
      phone: `010${String(10000000 + n).slice(-8)}`,
      passwordHash,
      role: Role.STUDENT,
      approved: true,
      blocked: false,
      levelId: levels[i % levels.length].id,
      image: `https://i.pravatar.cc/150?u=student${n}`,
    };
  });

  await prisma.user.createMany({ data: bulkStudents });

  const allStudents = await prisma.user.findMany({
    where: { role: Role.STUDENT },
    select: { id: true, levelId: true, email: true },
  });

  void instructor2;

  const course = await prisma.course.create({
    data: {
      title: "أساسيات الفيزياء: من الميكانيكا إلى الطاقة",
      description:
        "دورة شاملة لتأسيس مفاهيم الفيزياء: الحركة، القوى، قوانين نيوتن، الشغل والطاقة، مع أمثلة تطبيقية وتمارين تفاعلية واختبارات قصيرة.",
      coverUrl:
        "https://images.unsplash.com/photo-1636466497217-26a8cbeaf0aa?w=1200&q=80",
      published: true,
      instructorId: instructor.id,
      levelId: levels[0].id,
      modules: {
        create: [
          {
            title: "الوحدة 01: مقدمة في الفيزياء",
            order: 0,
            lessons: {
              create: [
                {
                  title: "ما هي الفيزياء؟",
                  order: 0,
                  durationMin: 8,
                  blocks: {
                    create: [
                      {
                        type: BlockType.TEXT,
                        order: 0,
                        content:
                          "الفيزياء علم يدرس المادة والطاقة والتفاعلات بينهما. تهدف إلى وصف الظواهر الطبيعية بقوانين كمية يمكن اختبارها بالتجربة.",
                      },
                      {
                        type: BlockType.VIDEO,
                        order: 1,
                        content: "مقدمة مرئية عن الفيزياء",
                        mediaUrl:
                          "https://res.cloudinary.com/demo/video/upload/dog.mp4",
                      },
                    ],
                  },
                },
                {
                  title: "الكميات الفيزيائية والوحدات",
                  order: 1,
                  durationMin: 12,
                  blocks: {
                    create: [
                      {
                        type: BlockType.TEXT,
                        order: 0,
                        content:
                          "الكميات الأساسية تشمل الطول والكتلة والزمن. نستخدم النظام الدولي للوحدات (SI): المتر، الكيلوجرام، الثانية. فهم الوحدات ضروري لحل المسائل بدقة.",
                      },
                      {
                        type: BlockType.IMAGE,
                        order: 1,
                        content: "جدول الوحدات الأساسية",
                        mediaUrl:
                          "https://images.unsplash.com/photo-1509228468518-180dd4864904?w=1200&q=80",
                      },
                    ],
                  },
                },
                {
                  title: "القياس والخطأ التجريبي",
                  order: 2,
                  durationMin: 10,
                  blocks: {
                    create: [
                      {
                        type: BlockType.VIDEO,
                        order: 0,
                        content: "شرح القياس والدقة",
                        mediaUrl:
                          "https://res.cloudinary.com/demo/video/upload/dog.mp4",
                      },
                      {
                        type: BlockType.TEXT,
                        order: 1,
                        content:
                          "كل قياس له قدر من عدم اليقين. نفرّق بين الدقة (precision) والصحة (accuracy)، ونتعلم كيف نقلل الأخطاء المنهجية والعشوائية.",
                      },
                    ],
                  },
                },
              ],
            },
          },
          {
            title: "الوحدة 02: الحركة والقوى",
            order: 1,
            lessons: {
              create: [
                {
                  title: "الحركة في خط مستقيم",
                  order: 0,
                  durationMin: 20,
                  blocks: {
                    create: [
                      {
                        type: BlockType.TEXT,
                        order: 0,
                        content:
                          "الإزاحة والسرعة والتسارع تصف حركة الجسم. للعركة المنتظمة التسارع صفر، وللعركة المتغيرة بانتظام نستخدم معادلات الحركة الشهيرة مثل: v = v₀ + at و s = v₀t + ½at².",
                      },
                    ],
                  },
                },
                {
                  title: "قوانين نيوتن الثلاثة",
                  order: 1,
                  durationMin: 25,
                  blocks: {
                    create: [
                      {
                        type: BlockType.TEXT,
                        order: 0,
                        content:
                          "القانون الأول: الجسم يبقى على حالته ما لم تؤثر عليه قوة. الثاني: F = ma. الثالث: لكل فعل رد فعل مساوٍ في المقدار ومعاكس في الاتجاه.",
                      },
                    ],
                  },
                },
              ],
            },
          },
        ],
      },
    },
    include: { modules: { include: { lessons: true } } },
  });

  const firstLesson = course.modules[0].lessons[0];

  await prisma.quiz.create({
    data: {
      title: "اختبار قصير: مفاهيم الفيزياء الأساسية",
      lessonId: firstLesson.id,
      questions: {
        create: [
          {
            prompt: "ماذا تدرس الفيزياء بشكل أساسي؟",
            order: 0,
            options: {
              create: [
                { text: "اللغات والآداب فقط", isCorrect: false },
                { text: "المادة والطاقة وتفاعلاتهما", isCorrect: true },
                { text: "التاريخ والجغرافيا", isCorrect: false },
                { text: "الرسم والتصميم", isCorrect: false },
              ],
            },
          },
          {
            prompt: "ما وحدة قياس القوة في النظام الدولي؟",
            order: 1,
            options: {
              create: [
                { text: "الجول (J)", isCorrect: false },
                { text: "الواط (W)", isCorrect: false },
                { text: "النيوتن (N)", isCorrect: true },
                { text: "الأمبير (A)", isCorrect: false },
              ],
            },
          },
        ],
      },
    },
  });

  const level0Students = allStudents.filter((s) => s.levelId === levels[0].id);
  await prisma.enrollment.createMany({
    data: level0Students.map((s) => ({
      userId: s.id,
      courseId: course.id,
    })),
    skipDuplicates: true,
  });

  await prisma.lessonProgress.create({
    data: {
      userId: student.id,
      lessonId: firstLesson.id,
      watchPosition: 42,
      completed: true,
    },
  });

  const opensAt = new Date();
  opensAt.setDate(opensAt.getDate() - 1);
  const closesAt = new Date();
  closesAt.setDate(closesAt.getDate() + 14);

  await prisma.exam.create({
    data: {
      title: "امتحان أساسيات الفيزياء",
      description: "تقييم مؤقت يغطي المقدمة والحركة والقوى.",
      passage:
        "ينص قانون نيوتن الثاني على أن محصلة القوى المؤثرة على جسم تساوي حاصل ضرب كتلته في تسارعه (F = ma). كلما زادت الكتلة قل التسارع لنفس القوة، وكلما زادت القوة زاد التسارع لنفس الكتلة. يُستخدم هذا القانون لحل مسائل الحركة تحت تأثير قوى ثابتة مثل الجاذبية والاحتكاك.",
      courseId: course.id,
      levelId: levels[0].id,
      instructorId: instructor.id,
      durationMin: 30,
      opensAt,
      closesAt,
      questions: {
        create: [
          {
            prompt: "حسب النص، ماذا يحدث للتسارع إذا زادت الكتلة مع ثبات القوة؟",
            type: ExamQuestionType.MCQ,
            points: 2,
            order: 0,
            options: {
              create: [
                { text: "يزداد التسارع", isCorrect: false },
                { text: "يقل التسارع", isCorrect: true },
                { text: "يبقى التسارع كما هو دائمًا", isCorrect: false },
                { text: "ينعدم التسارع فورًا", isCorrect: false },
              ],
            },
          },
          {
            prompt: "اذكر صورة معادلة قانون نيوتن الثاني.",
            type: ExamQuestionType.SHORT_ANSWER,
            points: 3,
            order: 1,
          },
        ],
      },
    },
  });

  await prisma.calendarEvent.create({
    data: {
      title: "فترة امتحان أساسيات الفيزياء",
      description: "الامتحان مفتوح للطلاب المسجلين في الدورة.",
      startsAt: opensAt,
      endsAt: closesAt,
      courseId: course.id,
      createdById: instructor.id,
    },
  });

  await prisma.calendarEvent.create({
    data: {
      title: "ساعات مكتبية مباشرة",
      description: "أسئلة حول الوحدة الثانية: الحركة والقوى.",
      startsAt: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000),
      endsAt: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000 + 60 * 60 * 1000),
      courseId: course.id,
      createdById: instructor.id,
    },
  });

  const conversation = await prisma.conversation.create({
    data: {
      members: {
        create: [{ userId: instructor.id }, { userId: student.id }],
      },
      messages: {
        create: [
          {
            senderId: student.id,
            body: "أستاذ، هل يمكن توضيح الفرق بين السرعة والتسارع بمثال؟",
          },
          {
            senderId: instructor.id,
            body: "بالتأكيد. السرعة تصف معدل تغير الموقع، أما التسارع فيصف معدل تغير السرعة. راجع درس الحركة في خط مستقيم في الوحدة الثانية.",
          },
        ],
      },
    },
  });
  void conversation;

  const post = await prisma.communityPost.create({
    data: {
      title: "أفضل طريقة لمراجعة قوانين نيوتن؟",
      body: "ما التمارين أو الملخصات التي ساعدتكم أكثر في فهم F = ma وتطبيقاته؟",
      authorId: student.id,
      replies: {
        create: [
          {
            authorId: instructor.id,
            body: "ابدأ برسم مخطط الأجسام الحرة (Free-body diagram) لكل مسألة، ثم اكتب معادلات نيوتن على المحاور.",
          },
          {
            authorId: student2.id,
            body: "حليت مسائل مصعد ومواد متصلة بحبل؛ ساعدتني كثيرًا على فهم رد الفعل والقوى الداخلية.",
          },
        ],
      },
    },
  });
  void post;

  console.log("Seed complete:");
  console.log("  mohamedelsayed@gmail.com / password123  (instructor)");
  console.log("  instructor@lms.dev / password123        (instructor)");
  console.log("  student@lms.dev / password123           (student, level 1)");
  console.log("  student2@lms.dev / password123          (student, level 2)");
  console.log(`  + ${bulkStudents.length} bulk students (student003@lms.dev … student100@lms.dev)`);
  console.log(`  Total students: ${allStudents.length}`);
  console.log("  Bulk password: password123");
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });

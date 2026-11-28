"""Generate two-speaker contrast sets with separate objects and split by meeting topic."""
import json
import random
import sys
from itertools import combinations
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
sys.path[:0] = [str(ROOT), str(ROOT / "tests/engine/training")]
from build_pairs import ROWS
from engine.mobile.pair_input import TOPICS, pair_input

OBJECTS = ("плакат", "договор", "макет", "альбом", "стенд", "набор", "учебник", "календарь",
           "комплект", "баннер", "шкаф", "тираж", "справочник", "экран", "проект", "отчёт",
           "чертёж", "план", "портрет", "ролик", "прибор", "список", "счёт", "каталог",
           "терминал", "образец", "билет", "буклет", "сувенир", "рюкзак", "флаер", "значок")

# Columns are a concrete expectation, a different expectation about the same object,
# and a compatible paraphrase. Positives and negatives use the same wording frames.
FRAMES = {
    "срок": [
        ("Жду {o} в {x}.", "{o} сможем передать в {y}.", "Как раз в {x} он и будет."),
        ("Я записала выдачу на {x}.", "Мне на выдачу поставили {y}.", "Да, выдавать будем в {x}."),
        ("К открытию {o} уже нужен на месте.", "Привезу его после закрытия.", "Доставлю до открытия."),
        ("Про {o}: мы начинаем завтра?", "Начало послезавтра.", "Да, завтра."),
    ],
    "результат": [
        ("Мне нужен {o} с чехлом.", "Передам {o} без чехла.", "Чехол тоже передам."),
        ("{o} нужен уже готовый для клиента.", "К показу у меня будет только набросок.", "Клиент получит готовую версию."),
        ("{o} беру с инструкцией и запасными деталями.", "Детали туда не входят, только инструкция.", "И детали, и инструкция уже в комплекте."),
        ("Заказали {o} в цветном исполнении.", "По спецификации {o} чёрно-белый.", "Да, будет в цвете."),
        ("Нужен полный {o}, со всеми разделами.", "Подготовлю только первую часть.", "Все разделы включены."),
    ],
    "количество": [
        ("На {o} у меня заявка на {n} штук.", "У меня записано {m} штук.", "Все {n} будут."),
        ("Нам понадобится {n} экземпляров.", "Привезём только {m}.", "Подготовим ровно столько."),
        ("В коробку кладём по {n}.", "Я расфасовал по {m}.", "Я кладу по {n}."),
        ("Рассчитываем на два комплекта.", "В наличии только один комплект.", "Оба комплекта на месте."),
    ],
    "стоимость": [
        ("За {o} заложили {n} тысяч.", "Смета на {o} — {m} тысяч.", "В {n} тысяч укладываемся."),
        ("Доставка уже включена в счёт за {o}.", "За доставку будет отдельный счёт.", "Да, доплаты за доставку нет."),
        ("{o} предоставят бесплатно.", "За {o} надо заплатить.", "Денег за него не возьмут."),
        ("Я называл ставку за весь заказ.", "Я считал эту цифру ставкой за единицу.", "Эта цена за весь заказ целиком."),
    ],
    "ответственный": [
        ("За {o} отвечает {p}.", "В моих записях ответственный — {q}.", "Да, поручили это именно этому человеку."),
        ("{o} я лично передам заказчику.", "Я думала, передача на мне.", "Да, передай, пожалуйста."),
        ("{o} оформляют подрядчики.", "Оформление закрепили за нашей командой.", "Подрядчики подтвердили."),
        ("Ответственным поставили наш отдел.", "Я эту задачу поручил соседнему отделу.", "Ваш отдел уже назначен."),
    ],
    "место": [
        ("{o} выдаём у {a}.", "Я жду людей у {b}.", "Да, встречаемся у {a}."),
        ("Отвезу {o} в офис.", "Заказчик ждёт его на складе.", "Офис в курсе, что получит {o}."),
        ("Показ запланирован в помещении.", "Мы зарезервировали открытую площадку.", "Аудитория для показа уже готова."),
        ("Для встречи выбрали верхний этаж.", "Я буду ждать на нижнем этаже.", "Поднимусь наверх."),
    ],
    "способ": [
        ("{o} отправлю почтой.", "Мне говорили, что вы передадите его лично.", "Почтовый адрес уже отправил."),
        ("Регистрируем {o} на бумаге.", "Оформим его онлайн.", "Бланк для бумажного оформления у меня."),
        ("Оплачу {o} переводом.", "Принимаем только наличные.", "По переводу деньги примем."),
        ("Проводим показ по видеосвязи.", "Я предупредил, что все должны прийти лично.", "Ссылку на звонок разошлём."),
    ],
}
AGREE = ["Хорошо, принимаю твой вариант.", "Согласен, давай так.", "Ладно, записал твоё предложение как окончательное.", "Тогда меняю план на твой.", "Остановимся на этом, меня устраивает."]
OPEN = ["Это ещё обсудим.", "Вернёмся к этому после звонка.", "Оставим вопрос до вечера.", "Надо будет сверить записи."]
ASIDE = ["Вчера сменили код от двери.", "Секундочку, мне звонят.", "Проектор уже включён.", "Коллеги ждут в коридоре.", "Кофе закончился."]


def make(rng, objects, manual):
    rows = []
    def add(turns, issues):
        for i,j in combinations(range(len(turns)),2):
            if turns[i].split(":",1)[0] != turns[j].split(":",1)[0]:
                rows.append([*pair_input(turns,i,j),issues.get((i,j),[])])
    def dialogue(a,b,c,topic,other):
        s,t=rng.sample(["А: ","Б: "],2)
        prefix=[t+rng.choice(ASIDE)] if rng.random()<.4 else []
        middle=[s+rng.choice(ASIDE)] if rng.random()<.25 else []
        i=len(prefix);j=i+1+len(middle)
        first=prefix+[s+a]+middle
        add(first+[t+b],{(i,j):[topic]})
        add(first+[t+b,s+rng.choice(OPEN)],{(i,j):[topic]})
        add(first+[t+b,s+rng.choice(AGREE)],{})
        add(first+[t+c],{})
        add(first+[t+other],{})
        add(first+[t+"Мне это ещё предстоит выяснить."],{})
    for row in manual:
        topic,a,b,c=row.split("|")
        dialogue(a,b,c,topic,rng.choice(ASIDE))
    for o in objects:
        for topic, frames in FRAMES.items():
            for a,b,c in frames:
                x,y=rng.sample(["среду","пятницу","субботу","воскресенье"],2)
                name,othername=rng.sample(["Антон","Миша","Вера","Тимур","Ирина","Максим"],2)
                n,m=rng.sample([3,5,8,10,12,15,20,25,30,60,100],2)
                v,w=rng.sample(["вокзала","метро","входа","лифтового холла","павильона"],2)
                values=dict(o=o,x=x,y=y,p=name,q=othername,n=n,m=m,a=v,b=w)
                aa,bb,cc=[s.format(**values) for s in (a,b,c)]
                other=rng.choice([x for x in objects if x!=o])
                dialogue(aa,bb,cc,topic,f"А по другому заказу — {other} — условия сообщат отдельно.")
    # Balance hard negatives across topics, rather than filling a batch with unrelated asides.
    unique={(a,b):labels for a,b,labels in rows}
    pos=[[a,b,l] for (a,b),l in unique.items() if l]
    neg=[[a,b,l] for (a,b),l in unique.items() if not l]
    rng.shuffle(neg)
    out=pos+neg[:2*len(pos)]
    rng.shuffle(out)
    return out


if __name__=="__main__":
    directory=Path(sys.argv[1]); directory.mkdir(exist_ok=True,parents=True)
    rng=random.Random(283)
    train=make(rng,OBJECTS[:-6],ROWS)
    valid=make(rng,OBJECTS[-6:],[])
    keys={(a,b) for a,b,_ in train}
    valid=[r for r in valid if tuple(r[:2]) not in keys]
    for name,rows in [('train',train),('valid',valid)]:
        (directory/(name+'.json')).write_text(json.dumps(rows,ensure_ascii=False),encoding='utf-8')
        print(name,len(rows))

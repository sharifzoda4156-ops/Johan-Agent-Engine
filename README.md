касса для поездок

сначала записать всех, кто едет (даже если человек ни за что не платил):

    python -m kassa.cli people Саша Фаррух Джон

расходы:

    python -m kassa.cli add Саша 300 бензин
    python -m kassa.cli add Саша 90,50 чай --for Саша,Фаррух
    python -m kassa.cli list
    python -m kassa.cli rm 2
    python -m kassa.cli split 3 --for Саша,Джон   # поменять, на кого делить
    python -m kassa.cli split 3 4 5               # делить на всех

без `--for` расход делится на всех, кто есть в кассе, включая добавленных позже.

выписка из банка (Саша — чья карта):

    python -m kassa.cli import Саша примеры/vypiska.csv

один и тот же файл можно грузить сколько угодно раз, не задвоится. удалённое через `rm`
при повторной загрузке не возвращается. отклонённые операции и переводы между людьми
в расходы не идут, программа их показывает отдельно.

если кто-то кому-то вернул деньги (Фаррух перевёл Саше 500):

    python -m kassa.cli add Фаррух 500 перевод --for Саша

кто сколько должен и кто кому переводит:

    python -m kassa.cli balance
    python -m kassa.cli settle

на каждую поездку лучше свой файл: `python -m kassa.cli --file iskanderkul.json ...`

тесты: python -m unittest

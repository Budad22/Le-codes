"""Shared representation for a pair of turns in a two-person meeting."""
TOPICS = ["срок", "результат", "количество", "стоимость", "ответственный", "место", "способ"]


def pair_input(turns, left, right):
    def excerpt(line):
        return line.split(":", 1)[1].strip()

    first = excerpt(turns[left])
    second = excerpt(turns[right])
    # Preserve both claims when a long meeting has to be truncated.
    claims = f"Первая позиция: {first} Вторая позиция: {second}"
    def described(lines):
        return " ".join(lines) or "—"
    context = f"После ответа: {described(turns[right+1:])} Между: {described(turns[left+1:right])} До: {described(turns[:left])}"
    return claims, context

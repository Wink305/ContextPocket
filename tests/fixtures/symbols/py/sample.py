def add(a, b):
    return a + b


class Greeter:
    def __init__(self, name):
        self.name = name

    def greet(self):
        def inner():
            return "hi " + self.name
        return inner()


def top():
    return add(1, 2)

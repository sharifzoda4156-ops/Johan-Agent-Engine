# Рассылка по дому

    ruby bin/send.rb "Завтра с 9 до 14 не будет воды"

Жильцы в data/residents.csv. SMS уходят через шлюз дома (lib/gateway.rb), адрес и ключ в переменных SMS_URL и SMS_KEY.

Тесты: `ruby test/test_message.rb`

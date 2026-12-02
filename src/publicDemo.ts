import type { Batch } from './demo'

const examples = [
  ['momlife', 'Материнство', 'Пермь'],
  ['citywalk', 'Городские обзоры', 'Казань'],
  ['ugc', 'UGC и обзоры товаров', 'Самара'],
  ['family', 'Семейный блог', 'Тула'],
] as const

export function demoBatches(): Batch[] {
  return Array.from({ length: 16 }, (_, index) => {
    const batch = 16 - index
    const contacts = Array.from({ length: 40 }, (_, offset) => {
      const number = (batch - 1) * 40 + offset + 1
      const [name, topic, city] = examples[offset % examples.length]!
      const handle = `@demo_${name}_${number}`
      return {
        number, batch, instagram: handle, telegram: handle, telegramUrl: '#',
        city, topic, activity: '18 публикаций за 3 месяца', views: 'От 1 000 до 5 000',
        telegramEvidence: 'Демонстрационный контакт', cityEvidence: 'Демонстрационные данные', checked: '',
      }
    })
    return { number: batch, contacts }
  })
}

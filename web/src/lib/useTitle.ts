import { useEffect } from 'react';

export function useTitle(title: string): void {
  useEffect(() => {
    document.title = title ? `${title} | Azure practice exams` : 'Azure practice exams';
  }, [title]);
}

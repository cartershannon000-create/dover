import { SURFACE } from '../bridge';
import { ChatApp } from '../chat';
import { mount } from '../mount';
import { CHAT_CSS } from '../styles';

// Side-bar Chat section ("docked": follows the opened task) or an editor tab for one run.
mount(<ChatApp docked={SURFACE === 'docked'} />, CHAT_CSS, true);
